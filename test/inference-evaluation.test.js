import test from 'node:test';
import assert from 'node:assert/strict';
import { runLocalInference, getLocalInferenceStatus, LOCAL_INFERENCE_ENDPOINT } from '../src/inference.js';
import { evaluateLocalModel } from '../src/evaluation.js';

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('local inference is pinned to loopback and returns bounded model telemetry', async () => {
  let requestedUrl;
  let request;
  const result = await runLocalInference({
    model: 'qwen2.5-coder:7b',
    prompt: 'Return FORGE_READY.',
    system: 'Follow the exact instruction.',
    temperature: 0.2,
    topP: 0.9,
    maxTokens: 64,
    fetchImplementation: async (url, options) => {
      requestedUrl = url;
      request = options;
      return jsonResponse({
        response: 'FORGE_READY',
        total_duration: 2_000_000_000,
        load_duration: 200_000_000,
        prompt_eval_count: 18,
        eval_count: 6,
        eval_duration: 1_000_000_000,
      });
    },
  });
  assert.equal(requestedUrl, LOCAL_INFERENCE_ENDPOINT + '/api/generate');
  assert.equal(request.redirect, 'error');
  assert.equal(request.cache, 'no-store');
  assert.deepEqual(JSON.parse(request.body), {
    model: 'qwen2.5-coder:7b',
    prompt: 'Return FORGE_READY.',
    system: 'Follow the exact instruction.',
    stream: false,
    options: { temperature: 0.2, top_p: 0.9, num_predict: 64 },
  });
  assert.equal(result.response, 'FORGE_READY');
  assert.equal(result.localOnly, true);
  assert.equal(result.metrics.totalMs, 2000);
  assert.equal(result.metrics.promptTokens, 18);
  assert.equal(result.metrics.generatedTokens, 6);
  assert.equal(result.metrics.tokensPerSecond, 6);
});

test('local inference validates model, prompt, options and timeout before network access', async () => {
  let calls = 0;
  const fetchImplementation = async () => { calls += 1; return jsonResponse({ response: 'ok' }); };
  await assert.rejects(() => runLocalInference({
    model: 'https://example.com/model', prompt: 'hello', fetchImplementation,
  }), /valid local Ollama model/);
  await assert.rejects(() => runLocalInference({
    model: 'local-model', prompt: ' ', fetchImplementation,
  }), /prompt must contain/);
  await assert.rejects(() => runLocalInference({
    model: 'local-model', prompt: 'hello', temperature: 3, fetchImplementation,
  }), /temperature/);
  await assert.rejects(() => runLocalInference({
    model: 'local-model', prompt: 'hello', timeoutMs: 10, fetchImplementation,
  }), /timeoutMs/);
  assert.equal(calls, 0);
});

test('local inference rejects oversized responses before parsing', async () => {
  await assert.rejects(() => runLocalInference({
    model: 'local-model',
    prompt: 'hello',
    fetchImplementation: async () => new Response('x'.repeat(300 * 1024), { status: 200 }),
  }), /size limit/);
});

test('local model status reports a bounded Ollama model inventory', async () => {
  const status = await getLocalInferenceStatus(async (url, options) => {
    assert.equal(url, LOCAL_INFERENCE_ENDPOINT + '/api/tags');
    assert.equal(options.method, 'GET');
    return jsonResponse({ models: [
      { name: 'llama3.2:3b', size: 1024 },
      { name: '../invalid', size: 10 },
      { name: 'qwen2.5:7b', size: -1 },
    ] });
  });
  assert.equal(status.status, 'online');
  assert.equal(status.localOnly, true);
  assert.deepEqual(status.models, [
    { name: 'llama3.2:3b', size: 1024 },
    { name: 'qwen2.5:7b', size: null },
  ]);
});

test('model evaluation computes ordered case results and a thresholded quality gate', async () => {
  const events = [];
  const evaluation = await evaluateLocalModel({
    model: 'qwen2.5-coder:7b',
    cases: [
      { id: 'exact', prompt: 'one', expected: 'ONE' },
      { id: 'contains', prompt: 'two', expected: 'ready', match: 'contains' },
      { id: 'fails', prompt: 'three', expected: 'green' },
    ],
    minimumScore: 60,
    concurrency: 2,
    runInference: async ({ prompt }) => ({
      response: prompt === 'one' ? 'ONE' : prompt === 'two' ? 'FORGE_READY' : 'amber',
      metrics: { generatedTokens: 2 },
    }),
    onEvent: (event) => events.push(event),
  });
  assert.equal(evaluation.score, 67);
  assert.equal(evaluation.verdict, 'passed');
  assert.equal(evaluation.qualityGate, true);
  assert.deepEqual(evaluation.counts, {
    total: 3, passed: 2, failed: 1, errors: 0, cancelled: 0, skipped: 0,
  });
  assert.deepEqual(evaluation.cases.map((item) => item.id), ['exact', 'contains', 'fails']);
  assert.equal(evaluation.cases[0].status, 'passed');
  assert.equal(evaluation.cases[1].status, 'passed');
  assert.equal(evaluation.cases[2].status, 'failed');
  assert.equal(events.length, 3);
  assert.ok(Number.isFinite(evaluation.latency.p95Ms));
});

test('model evaluation fails the gate for inference errors and rejects unsafe datasets', async () => {
  const result = await evaluateLocalModel({
    model: 'local-model',
    cases: [{ id: 'timeout', prompt: 'test', expected: 'ok' }],
    runInference: async () => { throw new Error('model unavailable'); },
  });
  assert.equal(result.verdict, 'failed');
  assert.equal(result.counts.errors, 1);
  assert.equal(result.qualityGate, false);
  await assert.rejects(() => evaluateLocalModel({
    model: 'local-model',
    cases: [{ id: 'one', prompt: 'test', expected: 'ok', command: 'rm -rf .' }],
    runInference: async () => ({ response: 'ok' }),
  }), /Unsupported evaluation case field/);
  await assert.rejects(() => evaluateLocalModel({
    model: 'local-model',
    cases: [],
    runInference: async () => ({ response: 'ok' }),
  }), /between 1 and 50/);
});

test('local model discovery supports JSON-only injected transports used by existing tests', async () => {
  const status = await getLocalInferenceStatus(async () => ({
    ok: true,
    json: async () => ({ models: [{ name: 'hf.co/example/model:latest', size: 4096 }] }),
  }));
  assert.equal(status.status, 'online');
  assert.equal(status.models[0].name, 'hf.co/example/model:latest');
});
