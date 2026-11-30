import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runExecutionEngine } from '../src/engine/index.js';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-trace-compare-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-trace-compare-fixture',
    version: '1.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withServer(projectRoot, callback) {
  const server = createGuiServer(projectRoot, {
    stateDirectory: path.join(projectRoot, '.forge-trace-compare-auth'),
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
        username: 'forge-trace-owner',
        displayName: 'Trace Owner',
        password: 'forge-trace-owner-password',
        confirmPassword: 'forge-trace-owner-password',
        settings: { workspacePath: projectRoot },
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

function step(name, exitCode = 0) {
  return {
    adapter: 'node',
    name,
    command: process.execPath,
    args: ['-e', 'process.exit(' + exitCode + ')'],
    timeoutMs: 5000,
  };
}

test('authenticated trace comparison API returns per-check regressions and rejects anonymous access', async () => {
  const f = fixture();
  try {
    const baseline = await runExecutionEngine({
      projectRoot: f.root,
      source: 'gui-trace-test',
      timeoutMs: 5000,
      steps: [step('fixture:stable'), step('fixture:regression')],
    });
    const candidate = await runExecutionEngine({
      projectRoot: f.root,
      source: 'gui-trace-test',
      timeoutMs: 5000,
      steps: [step('fixture:stable'), step('fixture:regression', 1), step('fixture:added')],
    });

    await withServer(f.root, async ({ origin, request }) => {
      const query = '?baseline=' + encodeURIComponent(baseline.traceId)
        + '&candidate=' + encodeURIComponent(candidate.traceId);
      const anonymous = await fetch(origin + '/api/traces/compare' + query);
      assert.equal(anonymous.status, 401);

      const response = await request(origin + '/api/traces/compare' + query);
      assert.equal(response.status, 200);
      const { comparison } = await response.json();
      assert.equal(comparison.qualityGateRegressed, true);
      assert.equal(comparison.gatePassed, false);
      assert.equal(comparison.summary.regressions, 1);
      assert.equal(comparison.summary.added, 1);
      assert.equal(comparison.regressions[0].name, 'fixture:regression');

      const allowed = await request(origin + '/api/traces/compare' + query
        + '&maxRegressions=1&maxScoreDrop=40&maxRuntimeIncreasePercent=10000');
      assert.equal(allowed.status, 200);
      const allowedComparison = (await allowed.json()).comparison;
      assert.equal(allowedComparison.gatePassed, true);
      assert.equal(allowedComparison.thresholds.maxRegressions, 1);

      const invalidThreshold = await request(origin + '/api/traces/compare' + query
        + '&maxRegressions=-1');
      assert.equal(invalidThreshold.status, 400);

      const same = await request(origin + '/api/traces/compare?baseline='
        + baseline.traceId + '&candidate=' + baseline.traceId);
      assert.equal(same.status, 400);
      assert.match((await same.json()).error, /different/);

      const missing = await request(origin + '/api/traces/compare?baseline=' + baseline.traceId);
      assert.equal(missing.status, 400);
      assert.match((await missing.json()).error, /both baseline and candidate/i);
    });
  } finally {
    f.cleanup();
  }
});
