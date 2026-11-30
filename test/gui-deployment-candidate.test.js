import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-deployment-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-gui-deployment-fixture', version: '1.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withServer(projectRoot, callback) {
  const server = createGuiServer(projectRoot, {
    stateDirectory: path.join(projectRoot, '.forge-deployment-auth'),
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
        username: 'forge-deploy-owner',
        displayName: 'FORGE Deploy Owner',
        password: 'forge-deployment-owner-password',
        confirmPassword: 'forge-deployment-owner-password',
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

test('deployment API separates local candidate checks from protected public publication gates', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const anonymous = await fetch(origin + '/api/deployment/candidate-plan');
      assert.equal(anonymous.status, 401);

      const localPlanResponse = await request(origin + '/api/deployment/candidate-plan');
      assert.equal(localPlanResponse.status, 200);
      const localPlan = await localPlanResponse.json();
      assert.equal(localPlan.mode, 'local-candidate');
      assert.equal(localPlan.publishPerformed, false);
      assert.equal(localPlan.ready, false);
      assert.ok(localPlan.checks.some((item) => item.id === 'verification' && item.status === 'blocked'));
      assert.ok(localPlan.publishGates.some((item) => item.id === 'apt-key'));

      const publicPlanResponse = await request(origin + '/api/deployment/plan');
      assert.equal(publicPlanResponse.status, 200);
      const publicPlan = await publicPlanResponse.json();
      assert.equal(publicPlan.mode, 'preflight-only');
      assert.equal(publicPlan.publishPerformed, false);

      const history = await request(origin + '/api/deployment/candidates');
      assert.deepEqual((await history.json()).candidates, []);

      const unconfirmed = await request(origin + '/api/deployment/build', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(unconfirmed.status, 400);
      assert.match((await unconfirmed.json()).error, /confirmation/i);

      const unsupported = await request(origin + '/api/deployment/build', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true, command: 'curl attacker.example' }),
      });
      assert.equal(unsupported.status, 400);
      assert.match((await unsupported.json()).error, /unsupported candidate build option/i);

      const blocked = await request(origin + '/api/deployment/build', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true, includeDebian: false }),
      });
      assert.equal(blocked.status, 400);
      assert.match((await blocked.json()).error, /verification|evaluation/i);
      const after = await request(origin + '/api/deployment/candidates');
      assert.deepEqual((await after.json()).candidates, []);
    });
  } finally {
    f.cleanup();
  }
});
