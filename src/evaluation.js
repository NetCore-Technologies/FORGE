import { randomUUID } from 'node:crypto';
import { runLocalInference } from './inference.js';

const MODEL_ID = /^(?!https?:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const MATCH_MODES = new Set(['exact', 'contains', 'starts-with']);

function validateCases(cases) {
  if (!Array.isArray(cases) || cases.length < 1 || cases.length > 50) {
    throw new TypeError('Evaluation requires between 1 and 50 test cases.');
  }
  const ids = new Set();
  return cases.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new TypeError('Each evaluation case must be an object.');
    }
    const allowed = new Set(['id', 'prompt', 'expected', 'match', 'caseSensitive']);
    const unexpected = Object.keys(item).filter((key) => !allowed.has(key));
    if (unexpected.length) throw new TypeError('Unsupported evaluation case field(s): ' + unexpected.join(', '));
    const id = item.id === undefined ? 'case-' + (index + 1) : item.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || ids.has(id)) {
      throw new TypeError('Evaluation case IDs must be unique short identifiers.');
    }
    if (typeof item.prompt !== 'string' || !item.prompt.trim() || item.prompt.length > 12_000) {
      throw new TypeError('Each evaluation prompt must contain 1–12000 characters.');
    }
    if (typeof item.expected !== 'string' || item.expected.length < 1 || item.expected.length > 4000) {
      throw new TypeError('Each expected result must contain 1–4000 characters.');
    }
    const match = item.match === undefined ? 'exact' : item.match;
    if (!MATCH_MODES.has(match)) {
      throw new TypeError('Evaluation match must be exact, contains or starts-with.');
    }
    if (item.caseSensitive !== undefined && typeof item.caseSensitive !== 'boolean') {
      throw new TypeError('caseSensitive must be a boolean.');
    }
    ids.add(id);
    return {
      id,
      prompt: item.prompt,
      expected: item.expected,
      match,
      caseSensitive: item.caseSensitive === true,
    };
  });
}

function matches(actual, expected, mode, caseSensitive) {
  const left = caseSensitive ? actual : actual.toLocaleLowerCase('en-US');
  const right = caseSensitive ? expected : expected.toLocaleLowerCase('en-US');
  if (mode === 'contains') return left.includes(right);
  if (mode === 'starts-with') return left.startsWith(right);
  return left === right;
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * fraction) - 1)];
}

export async function evaluateLocalModel({
  fetchImplementation = globalThis.fetch,
  runInference = runLocalInference,
  model,
  cases,
  minimumScore = 100,
  concurrency = 1,
  timeoutMs = 60_000,
  signal,
  onEvent,
} = {}) {
  if (typeof model !== 'string' || !MODEL_ID.test(model)) {
    throw new TypeError('A valid local Ollama model name is required.');
  }
  if (typeof runInference !== 'function') throw new TypeError('runInference must be a function.');
  if (!Number.isSafeInteger(minimumScore) || minimumScore < 0 || minimumScore > 100) {
    throw new RangeError('minimumScore must be an integer between 0 and 100.');
  }
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 4) {
    throw new RangeError('concurrency must be an integer between 1 and 4.');
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180_000) {
    throw new RangeError('timeoutMs must be an integer between 1000 and 180000.');
  }
  if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function')) {
    throw new TypeError('signal must be an AbortSignal.');
  }
  if (onEvent !== undefined && typeof onEvent !== 'function') {
    throw new TypeError('onEvent must be a function.');
  }
  const catalog = validateCases(cases);
  const started = Date.now();
  const results = new Array(catalog.length);
  let nextIndex = 0;

  const emit = (event) => {
    if (onEvent) {
      try { onEvent({ ...event, timestamp: new Date().toISOString() }); } catch { /* Observers cannot fail a benchmark. */ }
    }
  };

  async function worker() {
    while (!signal?.aborted) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= catalog.length) return;
      const item = catalog[index];
      const caseStarted = Date.now();
      try {
        const inference = await runInference({
          fetchImplementation,
          model,
          prompt: item.prompt,
          timeoutMs,
          signal,
        });
        if (!inference || typeof inference.response !== 'string') {
          throw new Error('Inference provider returned no text response.');
        }
        const durationMs = Math.max(0, Date.now() - caseStarted);
        const passed = matches(inference.response, item.expected, item.match, item.caseSensitive);
        results[index] = {
          id: item.id,
          status: passed ? 'passed' : 'failed',
          passed,
          match: item.match,
          expected: item.expected,
          response: inference.response.slice(0, 8192),
          durationMs,
          ...(inference.metrics ? { inferenceMetrics: inference.metrics } : {}),
        };
      } catch (cause) {
        results[index] = {
          id: item.id,
          status: signal?.aborted ? 'cancelled' : 'error',
          passed: false,
          match: item.match,
          expected: item.expected,
          durationMs: Math.max(0, Date.now() - caseStarted),
          error: (cause instanceof Error ? cause.message : String(cause)).slice(0, 400),
        };
      }
      emit({
        type: 'model.evaluation.case.completed',
        caseId: item.id,
        status: results[index].status,
        durationMs: results[index].durationMs,
        completed: results.filter(Boolean).length,
        total: catalog.length,
      });
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, catalog.length) }, () => worker()));
  for (let index = 0; index < results.length; index += 1) {
    if (!results[index]) {
      results[index] = {
        id: catalog[index].id,
        status: signal?.aborted ? 'cancelled' : 'skipped',
        passed: false,
        match: catalog[index].match,
        expected: catalog[index].expected,
        durationMs: 0,
      };
    }
  }

  const counts = {
    total: results.length,
    passed: results.filter((item) => item.status === 'passed').length,
    failed: results.filter((item) => item.status === 'failed').length,
    errors: results.filter((item) => item.status === 'error').length,
    cancelled: results.filter((item) => item.status === 'cancelled').length,
    skipped: results.filter((item) => item.status === 'skipped').length,
  };
  const durations = results.filter((item) => item.status !== 'skipped').map((item) => item.durationMs);
  const score = Math.round((counts.passed / counts.total) * 100);
  const verdict = counts.cancelled > 0 ? 'cancelled'
    : counts.errors > 0 || counts.skipped > 0 || score < minimumScore ? 'failed' : 'passed';
  return {
    schemaVersion: 1,
    evaluationId: randomUUID(),
    provider: 'ollama',
    model,
    localOnly: true,
    minimumScore,
    score,
    verdict,
    qualityGate: verdict === 'passed' && counts.total > 0,
    counts,
    latency: {
      averageMs: durations.length
        ? Math.round(durations.reduce((total, value) => total + value, 0) / durations.length) : null,
      p50Ms: percentile(durations, 0.5),
      p95Ms: percentile(durations, 0.95),
    },
    durationMs: Math.max(0, Date.now() - started),
    completedAt: new Date().toISOString(),
    cases: results,
  };
}
