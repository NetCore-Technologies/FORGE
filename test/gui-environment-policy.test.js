import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-environment-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-gui-environment-fixture', version: '1.0.0', scripts: { test: 'node --test' },
  }));
  mkdirSync(path.join(root, '.forge'));
  writeFileSync(path.join(root, '.forge', 'config.json'), JSON.stringify({
    version: 2, project: 'gui-env', verification: { profile: 'standard' }, retention: { maxEvents: 5000 },
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withServer(root, callback) {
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
        username: 'forge-environment',
        displayName: 'FORGE Environment',
        password: 'forge-environment-password-strong',
        confirmPassword: 'forge-environment-password-strong',
        settings: {
          workspacePath: root, theme: 'evening', morningStart: '07:00',
          eveningStart: '18:00', sessionTimeoutMinutes: 60,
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

test('Control Center reads and updates the verification environment allowlist', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const initial = await request(origin + '/api/environment-policy');
      assert.equal(initial.status, 200);
      const data = await initial.json();
      assert.deepEqual(data.allowlist, []);
      assert.ok(data.baseline.includes('PATH'));

      const updated = await request(origin + '/api/environment-policy', {
        method: 'PUT',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowlist: ['DEPLOY_REGION', 'FORGE_API_ENDPOINT'] }),
      });
      assert.equal(updated.status, 200);
      assert.deepEqual((await updated.json()).allowlist, ['DEPLOY_REGION', 'FORGE_API_ENDPOINT']);

      const saved = JSON.parse(readFileSync(path.join(f.root, '.forge', 'config.json'), 'utf8'));
      assert.deepEqual(saved.verification.environmentAllowlist, ['DEPLOY_REGION', 'FORGE_API_ENDPOINT']);
      assert.equal(JSON.stringify(saved).includes('secret-value'), false);

      const invalid = await request(origin + '/api/environment-policy', {
        method: 'PUT',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowlist: ['NODE_OPTIONS'] }),
      });
      assert.equal(invalid.status, 400);
    });
  } finally {
    f.cleanup();
  }
});
