import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createGuiServer } from '../src/gui.js';
const CANONICAL_ROADMAP_COMPLETED_COUNT = readFileSync(new URL('../docs/ROADMAP.md', import.meta.url), 'utf8')
  .split(String.fromCharCode(10)).filter((line) => line.startsWith('- [x] **F')).length;

function fixture(script) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-run-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-gui-run-fixture',
    version: '1.0.0',
    scripts: { test: script },
  }));
  mkdirSync(path.join(root, '.forge'));
  writeFileSync(path.join(root, '.forge', 'config.json'), JSON.stringify({
    version: 2,
    verification: { profile: 'standard' },
    retention: { maxEvents: 5000 },
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withServer(projectRoot, callback) {
  const stateDirectory = path.join(projectRoot, '.forge-auth-test');
  const server = createGuiServer(projectRoot, { stateDirectory });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const origin = 'http://127.0.0.1:' + address.port;
  const setup = await fetch(origin + '/api/auth/setup', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'forge-test',
      displayName: 'FORGE Test',
      password: 'forge-test-password-strong',
      confirmPassword: 'forge-test-password-strong',
      settings: { workspacePath: projectRoot, theme: 'evening', sessionTimeoutMinutes: 60 },
    }),
  });
  assert.equal(setup.status, 201);
  const cookie = String(setup.headers.get('set-cookie') || '').split(';', 1)[0];
  const request = (url, options = {}) => fetch(url, {
    ...options,
    headers: { ...(options.headers || {}), Cookie: cookie },
  });
  try {
    await callback({ origin, request, cookie });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function waitForRun(request, origin, id, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await request(origin + '/api/verification-runs/' + id, { cache: 'no-store' });
    assert.equal(response.status, 200);
    const { run } = await response.json();
    if (['passed', 'failed', 'cancelled', 'error'].includes(run.status)) return run;
    await delay(50);
  }
  throw new Error('Verification run did not finish before the test deadline.');
}

test('Control Center runs project checks and stores correlated evidence without command output', async () => {
  const f = fixture('node -e "process.exit(0)"');
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const response = await request(origin + '/api/verification-runs', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'quick', timeoutSeconds: 30, retries: 0, concurrency: 2 }),
      });
      assert.equal(response.status, 202);
      const { run: accepted } = await response.json();
      assert.equal(accepted.status, 'queued');
      assert.equal(accepted.total, 1);
      assert.equal(accepted.concurrency, 2);
      const completed = await waitForRun(request, origin, accepted.id);
      assert.equal(completed.status, 'passed');
      assert.equal(completed.checks[0].name, 'node:test');
      assert.equal(completed.checks[0].status, 'passed');
      assert.equal(Object.hasOwn(completed.checks[0], 'output'), false);
      assert.equal(completed.evidenceSaved, true);
      const events = readFileSync(path.join(f.root, '.forge', 'events.jsonl'), 'utf8')
        .trim().split(/\r?\n/).map((line) => JSON.parse(line));
      assert.equal(events.length, 1);
      assert.equal(events[0].type, 'verification');
      assert.equal(events[0].status, 'passed');
      assert.equal(events[0].correlationId, accepted.id);
      assert.equal(completed.traceId, accepted.id);
      assert.equal(completed.evaluation.qualityGate, true);
      const traceResponse = await request(origin + '/api/traces/' + accepted.id);
      assert.equal(traceResponse.status, 200);
      const tracePayload = await traceResponse.json();
      assert.equal(tracePayload.trace.status, 'passed');
      assert.equal(tracePayload.trace.evaluation.score, 100);
      const planExportResponse = await request(origin + '/api/export/plan?profile=quick&timeout=30&retries=0&concurrency=2');
      assert.equal(planExportResponse.status, 200);
      const planExport = await planExportResponse.json();
      assert.equal(planExport.filename, 'forge-execution-plan.json');
      assert.equal(planExport.contentType, 'application/json');
      const exportedPlan = JSON.parse(planExport.content);
      assert.equal(exportedPlan.type, 'forge.execution-plan');
      assert.equal(exportedPlan.concurrency, 2);
      const traceJsonExport = await request(origin + '/api/export/traces/' + accepted.id + '?format=json');
      assert.equal(traceJsonExport.status, 200);
      const exportedTrace = await traceJsonExport.json();
      assert.equal(exportedTrace.filename, 'forge-execution-' + accepted.id + '.json');
      assert.equal(JSON.parse(exportedTrace.content).traceId, accepted.id);
      const traceCsvExport = await request(origin + '/api/export/traces/' + accepted.id + '?format=csv');
      assert.equal(traceCsvExport.status, 200);
      assert.match((await traceCsvExport.json()).content, /traceId,check,status/);
      const traceJunitExport = await request(origin + '/api/export/traces/' + accepted.id + '?format=junit');
      assert.equal(traceJunitExport.status, 200);
      assert.match((await traceJunitExport.json()).content, /<testsuite name="FORGE execution"/);
      const invalidExport = await request(origin + '/api/export/traces/' + accepted.id + '?format=html');
      assert.equal(invalidExport.status, 400);
      const traceIndex = await (await request(origin + '/api/traces?limit=5')).json();
      assert.equal(traceIndex.traces[0].traceId, accepted.id);
      const enginePlan = await (await request(origin + '/api/engine/plan?profile=quick&concurrency=3')).json();
      assert.equal(enginePlan.engine, 'FORGE Execution Engine');
      assert.equal(enginePlan.concurrency, 3);
      assert.ok(enginePlan.stages.some((stage) => stage.id === 'trace'));
      const savedResponse = await request(origin + '/api/profiles', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'parallel-checks',
          description: 'Run the discovered test with four workers.',
          profile: 'quick',
          concurrency: 4,
          only: ['node:test'],
        }),
      });
      assert.equal(savedResponse.status, 201);
      assert.equal((await savedResponse.json()).profile.concurrency, 4);
      const savedRunResponse = await request(origin + '/api/verification-runs', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileName: 'parallel-checks' }),
      });
      assert.equal(savedRunResponse.status, 202);
      const { run: savedRun } = await savedRunResponse.json();
      assert.equal(savedRun.concurrency, 4);
      assert.equal((await waitForRun(request, origin, savedRun.id)).status, 'passed');
      const initialBudget = await request(origin + '/api/resource-budget');
      assert.equal(initialBudget.status, 200);
      assert.equal((await initialBudget.json()).resourceBudget.maxConcurrency, 8);
      const updatedBudget = await request(origin + '/api/resource-budget', {
        method: 'PUT',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxConcurrency: 2, maxOutputBytes: 4096 }),
      });
      assert.equal(updatedBudget.status, 200);
      assert.deepEqual((await updatedBudget.json()).resourceBudget, {
        maxConcurrency: 2,
        maxCheckTimeoutSeconds: 1800,
        maxOutputBytes: 4096,
        maxChecksPerRun: 500,
      });
      const overBudgetPlan = await request(origin + '/api/engine/plan?profile=quick&concurrency=3');
      assert.equal(overBudgetPlan.status, 400);
      const invalidBudget = await request(origin + '/api/resource-budget', {
        method: 'PUT',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxConcurrency: 9 }),
      });
      assert.equal(invalidBudget.status, 400);
      const deploymentPlan = await (await request(origin + '/api/deployment/plan')).json();
      assert.equal(deploymentPlan.mode, 'preflight-only');
      assert.equal(deploymentPlan.publishPerformed, false);
      const overview = await (await request(origin + '/api/overview')).json();
      assert.equal(overview.verification.status, 'passed');
    });
  } finally {
    f.cleanup();
  }
});

test('Control Center rejects cross-origin, origin-less and non-JSON execution requests', async () => {
  const f = fixture('node -e "process.exit(0)"');
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const payload = JSON.stringify({ profile: 'quick' });
      const withoutOrigin = await request(origin + '/api/verification-runs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload,
      });
      assert.equal(withoutOrigin.status, 403);
      const crossOrigin = await request(origin + '/api/verification-runs', {
        method: 'POST',
        headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' },
        body: payload,
      });
      assert.equal(crossOrigin.status, 403);
      const nonJson = await request(origin + '/api/verification-runs', {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'text/plain' }, body: payload,
      });
      assert.equal(nonJson.status, 415);
      const invalid = await request(origin + '/api/verification-runs', {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'unbounded', shell: 'arbitrary command' }),
      });
      assert.equal(invalid.status, 400);
      const invalidConcurrency = await request(origin + '/api/verification-runs', {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'quick', concurrency: 9 }),
      });
      assert.equal(invalidConcurrency.status, 400);
    });
  } finally {
    f.cleanup();
  }
});

test('Control Center exposes the same authenticated, searchable 1,000-feature roadmap', async () => {
  const f = fixture('node -e "process.exit(0)"');
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const unauthenticated = await fetch(origin + '/api/roadmap');
      assert.equal(unauthenticated.status, 401);

      const response = await request(origin + '/api/roadmap?q=F0136');
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.totalFeatures, 1000);
      assert.equal(result.completedFeatures, CANONICAL_ROADMAP_COMPLETED_COUNT);
      assert.equal(result.matchedFeatures, 1);
      assert.equal(result.domains.length, 1);
      assert.equal(result.domains[0].number, 3);
      assert.equal(result.domains[0].features[0].featureId, 'F0136');
      assert.equal(result.domains[0].features[0].title, 'Java Maven test adapter');

      const planned = await request(origin + '/api/roadmap?status=planned&domain=3&limit=5');
      assert.equal(planned.status, 200);
      const filtered = await planned.json();
      assert.equal(filtered.returnedFeatures, 5);
      assert.equal(filtered.domains[0].number, 3);
      assert.equal(filtered.domains[0].features.every((feature) => feature.complete === false), true);

      const invalid = await request(origin + '/api/roadmap?limit=1001');
      assert.equal(invalid.status, 400);
    });
  } finally {
    f.cleanup();
  }
});

test('Control Center prevents concurrent runs and cancels the active child process', async () => {
  const f = fixture('node -e "setTimeout(() => process.exit(0), 10000)"');
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const headers = { Origin: origin, 'Content-Type': 'application/json' };
      const start = await request(origin + '/api/verification-runs', {
        method: 'POST', headers, body: JSON.stringify({ profile: 'quick', timeoutSeconds: 30 }),
      });
      assert.equal(start.status, 202);
      const { run } = await start.json();
      const duplicate = await request(origin + '/api/verification-runs', {
        method: 'POST', headers, body: JSON.stringify({ profile: 'quick' }),
      });
      assert.equal(duplicate.status, 409);
      const cancel = await request(origin + '/api/verification-runs/' + run.id + '/cancel', {
        method: 'POST', headers,
      });
      assert.equal(cancel.status, 202);
      const completed = await waitForRun(request, origin, run.id);
      assert.equal(completed.status, 'cancelled');
      assert.equal(completed.checks[0].status, 'cancelled');
    });
  } finally {
    f.cleanup();
  }
});
