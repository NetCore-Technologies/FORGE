import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.js';
import { createGuiServer, startGui } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-cli-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-gui-cli-fixture',
    version: '1.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withControlCenter(root, callback) {
  const server = createGuiServer(root, { stateDirectory: path.join(root, '.forge-auth-test') });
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
        username: 'forge-cli-test',
        displayName: 'FORGE CLI Test',
        password: 'forge-cli-test-password',
        confirmPassword: 'forge-cli-test-password',
        settings: { workspacePath: root, theme: 'evening', sessionTimeoutMinutes: 60 },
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

test('GUI CLI runner exposes only allowlisted native commands and no shell input', async () => {
  const f = fixture();
  try {
    await withControlCenter(f.root, async ({ origin, request }) => {
      const recommendations = await request(origin + '/api/assistant/recommendations');
      assert.equal(recommendations.status, 200);
      const recommendationData = await recommendations.json();
      assert.equal(recommendationData.source, 'deterministic-local-signals');
      assert.ok(recommendationData.recommendations.some((item) => item.id === 'first-verification'));
      assert.ok(recommendationData.recommendations.every((item) => item.automaticAction === false));

      const actions = await request(origin + '/api/cli/actions');
      assert.equal(actions.status, 200);
      const data = await actions.json();
      assert.equal(data.arbitraryShell, false);
      assert.ok(data.actions.some((item) => item.id === 'engine-run'));
      assert.ok(data.actions.some((item) => item.id === 'languages'));

      const languageReport = await request(origin + '/api/cli/execute', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'languages' }),
      });
      assert.equal(languageReport.status, 200);
      const languageResult = await languageReport.json();
      assert.equal(languageResult.exitCode, 0);
      const composition = JSON.parse(languageResult.stdout);
      assert.ok(composition.languages.some((item) => item.id === 'python'));
      assert.ok(composition.languages.some((item) => item.id === 'rust'));

      const rejected = await request(origin + '/api/cli/execute', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'engine-run', profile: 'quick' }),
      });
      assert.equal(rejected.status, 400);
      assert.match((await rejected.json()).error, /Explicit confirmation/);

      const injection = await request(origin + '/api/cli/execute', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'node -e process.exit(0)' }),
      });
      assert.equal(injection.status, 400);

      const planResponse = await request(origin + '/api/cli/execute', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'engine-plan', profile: 'quick', timeoutSeconds: 30 }),
      });
      assert.equal(planResponse.status, 200);
      const plan = await planResponse.json();
      assert.equal(plan.executed, true);
      assert.equal(plan.shellUsed, false);
      assert.equal(plan.status, 'passed');
      assert.match(plan.stdout, /FORGE Execution Engine/);

      const runResponse = await request(origin + '/api/cli/execute', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'engine-run',
          profile: 'quick',
          timeoutSeconds: 30,
          confirmed: true,
        }),
      });
      assert.equal(runResponse.status, 200);
      const run = await runResponse.json();
      assert.equal(run.status, 'passed');
      assert.equal(run.shellUsed, false);
      assert.match(run.stdout, /"status": "passed"/);
      assert.ok(run.stdout.includes('"traceId"'));
    });
  } finally {
    f.cleanup();
  }
});


test('forge gui starts the Control Center directly without npm start', async () => {
  const f = fixture();
  let started;
  const output = { value: '' };
  try {
    const code = await main(['gui', '--port', '0'], {
      cwd: f.root,
      stdout: { write: (chunk) => { output.value += String(chunk); } },
      stderr: { write: () => {} },
      startGui: async (options) => {
        started = await startGui(options);
        return started;
      },
    });
    assert.equal(code, 0);
    assert.ok(started && started.port > 0);
    assert.match(output.value, /FORGE Control Center: http:\/\/127\.0\.0\.1:/);
    const response = await fetch(started.url);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /FORGE/i);
  } finally {
    if (started?.server?.listening) await new Promise((resolve) => started.server.close(resolve));
    f.cleanup();
  }
});
