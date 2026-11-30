import { Buffer } from 'node:buffer';

const OLLAMA_URL = 'http://127.0.0.1:11434';
const MODEL_ID = /^(?!https?:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_OUTPUT_CHARS = 128 * 1024;

function assertFetch(fetchImplementation) {
  if (typeof fetchImplementation !== 'function') {
    throw new TypeError('A fetch implementation is required.');
  }
}

function assertModel(model) {
  if (typeof model !== 'string' || !MODEL_ID.test(model)) {
    throw new TypeError('A valid local Ollama model name is required.');
  }
}

function createRequestContext(timeoutMs, signal) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180_000) {
    throw new RangeError('timeoutMs must be an integer between 1000 and 180000.');
  }
  if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function')) {
    throw new TypeError('signal must be an AbortSignal.');
  }
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    dispose() {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    },
  };
}

async function readBoundedText(response, maximumBytes) {
  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    throw new Error('Local Ollama response exceeded the configured size limit.');
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = typeof response.text === 'function'
      ? await response.text()
      : typeof response.json === 'function'
        ? JSON.stringify(await response.json())
        : null;
    if (typeof text !== 'string') throw new Error('Local Ollama returned an unreadable response body.');
    if (Buffer.byteLength(text, 'utf8') > maximumBytes) {
      throw new Error('Local Ollama response exceeded the configured size limit.');
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Local Ollama response exceeded the configured size limit.');
      }
      chunks.push(Buffer.from(item.value));
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function parseJson(text, description) {
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Expected a JSON object.');
    }
    return value;
  } catch {
    throw new Error('Local Ollama returned an invalid ' + description + ' response.');
  }
}

function nanosecondsToMilliseconds(value) {
  return Number.isSafeInteger(value) && value >= 0 ? Math.round(value / 1_000_000) : null;
}

export async function getLocalInferenceStatus(fetchImplementation = globalThis.fetch, {
  timeoutMs = 1600,
} = {}) {
  assertFetch(fetchImplementation);
  const context = createRequestContext(timeoutMs, undefined);
  try {
    const response = await fetchImplementation(OLLAMA_URL + '/api/tags', {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: context.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error('Local Ollama returned HTTP ' + response.status + '.');
    const payload = parseJson(await readBoundedText(response, 1024 * 1024), 'model inventory');
    const models = Array.isArray(payload.models) ? payload.models
      .filter((item) => item && typeof item.name === 'string' && MODEL_ID.test(item.name))
      .map((item) => ({
        name: item.name,
        size: Number.isSafeInteger(item.size) && item.size >= 0 ? item.size : null,
      }))
      .slice(0, 100) : [];
    return {
      provider: 'ollama',
      endpoint: OLLAMA_URL,
      status: 'online',
      models,
      localOnly: true,
    };
  } catch (cause) {
    if (cause instanceof TypeError) {
      throw new Error('Unable to connect to local Ollama at ' + OLLAMA_URL + '.');
    }
    throw cause;
  } finally {
    context.dispose();
  }
}

export async function runLocalInference({
  fetchImplementation = globalThis.fetch,
  model,
  prompt,
  system,
  temperature,
  topP,
  maxTokens,
  timeoutMs = 60_000,
  signal,
} = {}) {
  assertFetch(fetchImplementation);
  assertModel(model);
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32_000) {
    throw new TypeError('prompt must contain 1–32000 characters.');
  }
  if (system !== undefined && (typeof system !== 'string' || system.length > 8000)) {
    throw new TypeError('system must be a string no longer than 8000 characters.');
  }
  const options = {};
  if (temperature !== undefined) {
    if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
      throw new RangeError('temperature must be between 0 and 2.');
    }
    options.temperature = temperature;
  }
  if (topP !== undefined) {
    if (typeof topP !== 'number' || !Number.isFinite(topP) || topP < 0 || topP > 1) {
      throw new RangeError('topP must be between 0 and 1.');
    }
    options.top_p = topP;
  }
  if (maxTokens !== undefined) {
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 8192) {
      throw new RangeError('maxTokens must be an integer between 1 and 8192.');
    }
    options.num_predict = maxTokens;
  }

  const context = createRequestContext(timeoutMs, signal);
  const started = Date.now();
  try {
    const requestBody = { model, prompt, stream: false };
    if (system !== undefined && system.length) requestBody.system = system;
    if (Object.keys(options).length) requestBody.options = options;
    const response = await fetchImplementation(OLLAMA_URL + '/api/generate', {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: context.signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    });
    if (!response.ok) throw new Error('Local Ollama returned HTTP ' + response.status + '.');
    const payload = parseJson(await readBoundedText(response, MAX_RESPONSE_BYTES), 'inference');
    if (typeof payload.response !== 'string' || payload.response.length > MAX_OUTPUT_CHARS) {
      throw new Error('Local model returned an empty or oversized response.');
    }
    const durationMs = Math.max(0, Date.now() - started);
    return {
      provider: 'ollama',
      model,
      response: payload.response,
      localOnly: true,
      metrics: {
        durationMs,
        totalMs: nanosecondsToMilliseconds(payload.total_duration),
        loadMs: nanosecondsToMilliseconds(payload.load_duration),
        promptTokens: Number.isSafeInteger(payload.prompt_eval_count) && payload.prompt_eval_count >= 0
          ? payload.prompt_eval_count : null,
        generatedTokens: Number.isSafeInteger(payload.eval_count) && payload.eval_count >= 0
          ? payload.eval_count : null,
        tokensPerSecond: Number.isSafeInteger(payload.eval_count) && payload.eval_count > 0
          && Number.isSafeInteger(payload.eval_duration) && payload.eval_duration > 0
          ? Number((payload.eval_count / (payload.eval_duration / 1_000_000_000)).toFixed(2)) : null,
      },
      completedAt: new Date().toISOString(),
    };
  } catch (cause) {
    if (context.signal.aborted) {
      throw new Error(signal?.aborted
        ? 'Local model inference was cancelled.'
        : 'Local model inference exceeded its timeout.');
    }
    if (cause instanceof TypeError) {
      throw new Error('Unable to connect to local Ollama at ' + OLLAMA_URL + '.');
    }
    throw cause;
  } finally {
    context.dispose();
  }
}

export const LOCAL_INFERENCE_ENDPOINT = OLLAMA_URL;
