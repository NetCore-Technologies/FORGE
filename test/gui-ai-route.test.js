import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiServer } from '../src/gui.js';
import { inferExecutionPlan } from '../src/engine/index.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-ai-route-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-ai-route-fixture',
    version: '1.0.0',
    scripts: { test: 'node --test' },
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withOwnerSession(root, fetchImplementation, callback) {
  const server = createGuiServer(root, {
    stateDirectory: path.join(root, '.forge-auth-test'),
    fetch: fetchImplementation,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    const setup = await fetch(origin + '/api/auth/setup', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'forge-ai-test',
        displayName: 'FORGE AI Test',
        password: 'forge-ai-test-password',
        confirmPassword: 'forge-ai-test-password',
        settings: {
          workspacePath: root,
          theme: 'evening',
          sessionTimeoutMinutes: 60,
        },
      }),
    });
    assert.equal(setup.status, 201);
    const cookie = String(setup.headers.get('set-cookie') || '').split(';', 1)[0];
    const request = (url, options = {}) => fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Cookie: cookie },
    });
    await callback({ origin, request });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('AI plan draft route requires an authenticated owner and returns only a trusted local check selection', async () => {
  const f = fixture();
  try {
    const available = inferExecutionPlan(f.root, { profile: 'quick' }).checks;
    assert.ok(available.length > 0);
    const generationRequests = [];
    const fetchImplementation = async (url, options = {}) => {
      if (url.endsWith('/api/tags')) {
        return { ok: true, json: async () => ({ models: [{ name: 'qwen2.5-coder:7b' }] }) };
      }
      generationRequests.push({ url, options });
      return {
        ok: true,
        json: async () => ({
          response: JSON.stringify({
            selectedChecks: [available[0].name],
            rationale: 'Choose the first discovered check for this focused request.',
            riskNotes: [],
          }),
        }),
      };
    };
    await withOwnerSession(f.root, fetchImplementation, async ({ origin, request }) => {
      const unauthenticated = await fetch(origin + '/api/ai/plan-draft', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'qwen2.5-coder:7b', goal: 'Run tests', profile: 'quick' }),
      });
      assert.equal(unauthenticated.status, 401);

      const response = await request(origin + '/api/ai/plan-draft', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'qwen2.5-coder:7b', goal: 'Run the quickest relevant checks', profile: 'quick' }),
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assert.equal(payload.draft.executed, false);
      assert.equal(payload.draft.approvalRequired, true);
      assert.equal(payload.draft.localOnly, true);
      assert.deepEqual(payload.draft.selectedChecks.map((item) => item.name), [available[0].name]);
      assert.deepEqual(payload.draft.selectedChecks[0].args, available[0].args);
      assert.equal(generationRequests.length, 1);
      assert.equal(generationRequests[0].url, 'http://127.0.0.1:11434/api/generate');
      assert.equal(generationRequests[0].options.redirect, 'error');

      const rejected = await request(origin + '/api/ai/plan-draft', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'qwen2.5-coder:7b',
          goal: 'Run tests',
          profile: 'quick',
          command: 'rm -rf /',
        }),
      });
      assert.equal(rejected.status, 400);
      assert.match((await rejected.json()).error, /Unsupported AI planning option/);
    });
  } finally {
    f.cleanup();
  }
});
