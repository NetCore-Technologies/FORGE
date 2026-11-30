import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-profiles-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-profiles-fixture', version: '1.0.0',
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
        username: 'forge-test', displayName: 'FORGE Test',
        password: 'forge-profile-test-password',
        confirmPassword: 'forge-profile-test-password',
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
  throw new Error('Saved profile execution did not finish.');
}

test('Control Center creates, lists, executes and deletes saved profiles through authenticated APIs', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const headers = { Origin: origin, 'Content-Type': 'application/json' };
      const created = await request(origin + '/api/profiles', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'pre-merge',
          description: 'Run project test',
          profile: 'quick',
          timeoutSeconds: 30,
          retries: 0,
          concurrency: 2,
          only: ['node:test'],
        }),
      });
      assert.equal(created.status, 201);
      const item = (await created.json()).profile;
      assert.equal(item.name, 'pre-merge');
      assert.equal(item.concurrency, 2);
      assert.deepEqual(item.only, ['node:test']);

      const listed = await request(origin + '/api/profiles');
      assert.equal(listed.status, 200);
      assert.equal((await listed.json()).profiles.length, 1);

      const started = await request(origin + '/api/verification-runs', {
        method: 'POST', headers,
        body: JSON.stringify({ profileName: 'pre-merge' }),
      });
      assert.equal(started.status, 202);
      const accepted = (await started.json()).run;
      assert.equal(accepted.profile, 'saved:pre-merge');
      const finished = await waitForRun(request, origin, accepted.id);
      assert.equal(finished.status, 'passed');
      assert.equal(finished.concurrency, 2);
      assert.equal(finished.checks[0].name, 'node:test');

      const deletion = await request(origin + '/api/profiles/pre-merge', {
        method: 'DELETE',
        headers: { Origin: origin },
      });
      assert.equal(deletion.status, 200);
      assert.deepEqual(await deletion.json(), { deleted: true, name: 'pre-merge' });
      assert.equal((await (await request(origin + '/api/profiles')).json()).profiles.length, 0);
      assert.equal(readFileSync(path.join(f.root, '.forge', 'events.jsonl'), 'utf8').includes('"source":"saved-profile"'), true);
    });
  } finally {
    f.cleanup();
  }
});

test('Control Center rejects profile injection, unknown checks and cross-origin deletion', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const headers = { Origin: origin, 'Content-Type': 'application/json' };
      const unknown = await request(origin + '/api/profiles', {
        method: 'POST', headers,
        body: JSON.stringify({
          name: 'bad', profile: 'quick', only: ['node:made-up'], timeoutSeconds: 30, retries: 0,
        }),
      });
      assert.equal(unknown.status, 400);
      const injection = await request(origin + '/api/profiles', {
        method: 'POST', headers,
        body: JSON.stringify({
          name: 'bad', profile: 'quick', only: ['node:test'], timeoutSeconds: 30, retries: 0,
          command: 'rm -rf /',
        }),
      });
      assert.equal(injection.status, 400);
      const cross = await fetch(origin + '/api/profiles/bad', {
        method: 'DELETE', headers: { Cookie: '' },
      });
      assert.equal(cross.status, 403);
      const unauthenticated = await fetch(origin + '/api/profiles');
      assert.equal(unauthenticated.status, 401);
    });
  } finally {
    f.cleanup();
  }
});
