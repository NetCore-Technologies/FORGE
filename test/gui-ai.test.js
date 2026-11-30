import test from 'node:test';
import assert from 'node:assert/strict';
import { getLocalAiStatus } from '../src/gui.js';

test('local Ollama health probe discovers bounded model metadata without following redirects', async () => {
  let requestedUrl = '';
  let requestOptions;
  const models = Array.from({ length: 105 }, (_, index) => ({
    name: 'model-' + index,
    size: index + 1,
  }));
  models.splice(3, 0, null, { name: 42 }, { name: 'bad-size', size: -1 });
  const result = await getLocalAiStatus(async (url, options) => {
    requestedUrl = url;
    requestOptions = options;
    return { ok: true, json: async () => ({ models }) };
  });
  assert.equal(requestedUrl, 'http://127.0.0.1:11434/api/tags');
  assert.equal(requestOptions.redirect, 'error');
  assert.equal(requestOptions.method, 'GET');
  assert.equal(result.provider, 'ollama');
  assert.equal(result.status, 'online');
  assert.equal(result.endpoint, 'http://127.0.0.1:11434');
  assert.equal(result.models.length, 100);
  assert.deepEqual(result.models[0], { name: 'model-0', size: 1 });
  assert.deepEqual(result.models.find((item) => item.name === 'bad-size'), { name: 'bad-size', size: null });
});

test('local Ollama health probe fails closed on HTTP errors and unavailable providers', async () => {
  await assert.rejects(
    getLocalAiStatus(async () => ({ ok: false, status: 503 })),
    /Local Ollama returned HTTP 503/
  );
  await assert.rejects(
    getLocalAiStatus(async () => { throw new Error('connection refused'); }),
    /connection refused/
  );
});
