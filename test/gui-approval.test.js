import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-approval-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-gui-approval-fixture',
    version: '1.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
    forge: { verification: { requireApproval: true } },
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withServer(root, callback) {
  const server = createGuiServer(root, { stateDirectory: path.join(root, '.auth-test') });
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
        username: 'approval-owner',
        displayName: 'Approval Owner',
        password: 'forge-approval-test-password',
        confirmPassword: 'forge-approval-test-password',
        settings: { workspacePath: root },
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

async function waitForRun(request, origin, id) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const response = await request(origin + '/api/verification-runs/' + id);
    assert.equal(response.status, 200);
    const payload = await response.json();
    if (['passed', 'failed', 'cancelled', 'error'].includes(payload.run.status)) return payload.run;
    await delay(40);
  }
  throw new Error('Approval-controlled run did not finish.');
}

test('authenticated Control Center runs refuse missing approval and attribute approved executions', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const plan = await request(origin + '/api/engine/plan?profile=quick');
      assert.equal(plan.status, 200);
      assert.equal((await plan.json()).approvalRequired, true);

      const headers = { Origin: origin, 'Content-Type': 'application/json' };
      const denied = await request(origin + '/api/verification-runs', {
        method: 'POST',
        headers,
        body: JSON.stringify({ profile: 'quick', timeoutSeconds: 30, retries: 0, concurrency: 1 }),
      });
      assert.equal(denied.status, 403);
      assert.match((await denied.json()).error, /requires manual approval/);
      assert.equal((await request(origin + '/api/verification-runs')).status, 200);
      assert.equal((await (await request(origin + '/api/traces?limit=5')).json()).traces.length, 0);

      const started = await request(origin + '/api/verification-runs', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          profile: 'quick',
          timeoutSeconds: 30,
          retries: 0,
          concurrency: 1,
          approvalGranted: true,
          approvalMethod: 'python-sdk',
        }),
      });
      assert.equal(started.status, 202);
      const accepted = (await started.json()).run;
      assert.equal(accepted.approval.actor, 'approval-owner');
      assert.equal(accepted.approval.method, 'python-sdk');
      assert.equal(accepted.approval.scope, 'verification-run');
      const complete = await waitForRun(request, origin, accepted.id);
      assert.equal(complete.status, 'passed');
      assert.equal(complete.approval.actor, 'approval-owner');

      const trace = await request(origin + '/api/traces/' + accepted.id);
      assert.equal(trace.status, 200);
      const tracePayload = await trace.json();
      assert.ok(tracePayload.trace.events.some((event) => (
        event.type === 'engine.approval.granted' && event.actor === 'approval-owner'
      )));
      const evidence = readFileSync(path.join(f.root, '.forge', 'events.jsonl'), 'utf8')
        .trim().split(/\r?\n/).map((line) => JSON.parse(line));
      assert.equal(evidence[0].approval.actor, 'approval-owner');
      assert.equal(evidence[0].approval.method, 'python-sdk');
    });
  } finally {
    f.cleanup();
  }
});

test('approval requests reject forged attribution and cross-origin confirmation', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const headers = { Origin: origin, 'Content-Type': 'application/json' };
      const forged = await request(origin + '/api/verification-runs', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          profile: 'quick',
          approvalGranted: true,
          approvalMethod: 'operator',
        }),
      });
      assert.equal(forged.status, 400);
      const cross = await fetch(origin + '/api/verification-runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'quick', approvalGranted: true }),
      });
      assert.equal(cross.status, 403);
    });
  } finally {
    f.cleanup();
  }
});
