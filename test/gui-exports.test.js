import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-export-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-export-fixture',
    version: '1.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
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
        username: 'forge-test',
        displayName: 'FORGE Test',
        password: 'forge-export-test-password',
        confirmPassword: 'forge-export-test-password',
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
  const until = Date.now() + 10000;
  while (Date.now() < until) {
    const response = await request(origin + '/api/verification-runs/' + id);
    assert.equal(response.status, 200);
    const { run } = await response.json();
    if (['passed', 'failed', 'error', 'cancelled'].includes(run.status)) return run;
    await delay(40);
  }
  throw new Error('Execution did not finish.');
}

test('authenticated Control Center exports current plan and redacted traces in JSON, CSV and JUnit', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const plan = await request(origin + '/api/export/plan?profile=quick&timeout=30&concurrency=2&only=node%3Atest');
      assert.equal(plan.status, 200);
      const planPayload = await plan.json();
      assert.equal(planPayload.filename, 'forge-execution-plan.json');
      const exportedPlan = JSON.parse(planPayload.content);
      assert.equal(exportedPlan.type, 'forge.execution-plan');
      assert.equal(exportedPlan.concurrency, 2);
      assert.deepEqual(exportedPlan.checks.map((check) => check.name), ['node:test']);

      const started = await request(origin + '/api/verification-runs', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: 'quick',
          timeoutSeconds: 30,
          retries: 0,
          only: 'node:test',
        }),
      });
      assert.equal(started.status, 202);
      const { run } = await started.json();
      const completed = await waitForRun(request, origin, run.id);
      assert.equal(completed.status, 'passed');
      const traceId = completed.traceId || run.traceId;
      assert.match(traceId, /^[0-9a-f-]{36}$/i);

      for (const [format, contentType, extension] of [
        ['json', 'application/json', '.json'],
        ['csv', 'text/csv', '.csv'],
        ['junit', 'application/xml', '.xml'],
      ]) {
        const response = await request(origin + '/api/export/traces/' + traceId + '?format=' + format);
        assert.equal(response.status, 200);
        const payload = await response.json();
        assert.equal(payload.contentType, contentType);
        assert.ok(payload.filename.endsWith(extension));
        assert.equal(typeof payload.content, 'string');
        if (format === 'json') assert.equal(JSON.parse(payload.content).traceId, traceId);
        if (format === 'csv') assert.match(payload.content, /traceId,check,status/);
        if (format === 'junit') assert.match(payload.content, /<testsuite/);
      }

      const invalid = await request(origin + '/api/export/traces/' + traceId + '?format=yaml');
      assert.equal(invalid.status, 400);
      const unauthenticated = await fetch(origin + '/api/export/plan');
      assert.equal(unauthenticated.status, 401);
    });
  } finally {
    f.cleanup();
  }
});
