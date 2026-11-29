import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-inference-api-'));
  mkdirSync(path.join(root, 'workspace'));
  return { root, workspace: path.join(root, 'workspace'), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function withAuthenticatedServer(f, callback) {
  const stateDirectory = path.join(f.root, 'private-state');
  const server = createGuiServer(f.workspace, {
    stateDirectory,
    fetch: async (url, options = {}) => {
      if (url.endsWith('/api/tags')) {
        return jsonResponse({ models: [{ name: 'qwen2.5-coder:7b', size: 1024 }] });
      }
      if (url.endsWith('/api/generate')) {
        const request = JSON.parse(options.body);
        const response = request.prompt.includes('structured')
          ? '{"ok":true}'
          : request.prompt.includes('number') ? '42'
            : request.prompt.includes('benchmark') ? 'FORGE_READY' : 'LOCAL_READY';
        return jsonResponse({
          response,
          total_duration: 12_000_000,
          load_duration: 2_000_000,
          prompt_eval_count: 5,
          eval_count: 3,
          eval_duration: 6_000_000,
        });
      }
      throw new Error('Unexpected fake provider URL: ' + url);
    },
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = (route, { method = 'GET', body, cookie } = {}) => fetch(origin + route, {
    method,
    headers: {
      Origin: origin,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    const setup = await send('/api/auth/setup', {
      method: 'POST',
      body: {
        username: 'forge-inference',
        displayName: 'Inference Test',
        password: 'forge-inference-test-password',
        confirmPassword: 'forge-inference-test-password',
        settings: { workspacePath: f.workspace },
      },
    });
    assert.equal(setup.status, 201);
    const cookie = (setup.headers.get('set-cookie') || '').split(';', 1)[0];
    assert.match(cookie, /^forge_session=/);
    await callback({ send, cookie });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('authenticated Control Center exposes bounded loopback inference and model telemetry', async () => {
  const f = fixture();
  try {
    await withAuthenticatedServer(f, async ({ send, cookie }) => {
      const response = await send('/api/ai/infer', {
        method: 'POST',
        cookie,
        body: {
          model: 'qwen2.5-coder:7b',
          prompt: 'Return a local status.',
          temperature: 0.1,
          maxTokens: 24,
        },
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assert.equal(payload.inference.provider, 'ollama');
      assert.equal(payload.inference.response, 'LOCAL_READY');
      assert.equal(payload.inference.localOnly, true);
      assert.equal(payload.inference.metrics.generatedTokens, 3);
      assert.equal(payload.inference.metrics.tokensPerSecond, 500);
    });
  } finally { f.cleanup(); }
});

test('authenticated Control Center evaluates a user-owned benchmark dataset and returns a quality gate', async () => {
  const f = fixture();
  try {
    await withAuthenticatedServer(f, async ({ send, cookie }) => {
      const response = await send('/api/ai/evaluate', {
        method: 'POST',
        cookie,
        body: {
          model: 'qwen2.5-coder:7b',
          minimumScore: 100,
          concurrency: 2,
          cases: [
            { id: 'benchmark-ready', prompt: 'benchmark this response', expected: 'FORGE_READY', match: 'exact' },
            { id: 'structured-output', prompt: 'structured response', expected: '{"ok":true}', match: 'exact' },
          ],
        },
      });
      assert.equal(response.status, 200);
      const evaluation = await response.json();
      assert.equal(evaluation.provider, 'ollama');
      assert.equal(evaluation.localOnly, true);
      assert.equal(evaluation.verdict, 'passed');
      assert.equal(evaluation.qualityGate, true);
      assert.equal(evaluation.score, 100);
      assert.deepEqual(evaluation.cases.map((item) => item.status), ['passed', 'passed']);
    });
  } finally { f.cleanup(); }
});

test('inference API rejects anonymous callers, unknown models and unsupported execution fields', async () => {
  const f = fixture();
  try {
    await withAuthenticatedServer(f, async ({ send, cookie }) => {
      const anonymous = await send('/api/ai/evaluate', {
        method: 'POST',
        body: { model: 'qwen2.5-coder:7b', cases: [{ prompt: 'test', expected: 'test' }] },
      });
      assert.equal(anonymous.status, 401);

      const unknownModel = await send('/api/ai/infer', {
        method: 'POST',
        cookie,
        body: { model: 'https://example.com/model', prompt: 'never contact a remote host' },
      });
      assert.equal(unknownModel.status, 400);

      const unsafeDataset = await send('/api/ai/evaluate', {
        method: 'POST',
        cookie,
        body: {
          model: 'qwen2.5-coder:7b',
          cases: [{ id: 'bad', prompt: 'hello', expected: 'hello', command: 'rm -rf .' }],
        },
      });
      assert.equal(unsafeDataset.status, 400);
      assert.match((await unsafeDataset.json()).error, /Unsupported evaluation case field/);
    });
  } finally { f.cleanup(); }
});
