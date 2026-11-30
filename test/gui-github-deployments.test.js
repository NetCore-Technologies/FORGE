import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiServer } from '../src/gui.js';

async function withServer(root, callback) {
  const server = createGuiServer(root, { stateDirectory: path.join(root, '.forge-github-auth') });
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
        username: 'forge-github-owner',
        displayName: 'FORGE GitHub Owner',
        password: 'forge-github-password-strong',
        confirmPassword: 'forge-github-password-strong',
        settings: { workspacePath: root },
      }),
    });
    assert.equal(setup.status, 201);
    const cookie = String(setup.headers.get('set-cookie') || '').split(';', 1)[0];
    const request = (url) => fetch(url, { headers: { Cookie: cookie } });
    await callback({ origin, request });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GitHub deployment status endpoint is authenticated and safely unavailable without a GitHub origin', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-github-deployments-'));
  try {
    mkdirSync(path.join(root, '.git'), { recursive: true });
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'forge-github-fixture', version: '1.0.0' }));
    await withServer(root, async ({ origin, request }) => {
      assert.equal((await fetch(origin + '/api/deployment/github')).status, 401);
      const response = await request(origin + '/api/deployment/github');
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.available, false);
      assert.deepEqual(data.deployments, []);
      assert.equal(JSON.stringify(data).includes('GITHUB_TOKEN'), false);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
