import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-workspace-picker-'));
  mkdirSync(path.join(root, 'Projects'));
  mkdirSync(path.join(root, 'Documents'));
  writeFileSync(path.join(root, 'README.md'), '# Workspace fixture\n');
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withUnconfiguredServer(projectRoot, callback) {
  const stateDirectory = path.join(projectRoot, '.forge-picker-state');
  const server = createGuiServer(projectRoot, { stateDirectory });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const origin = 'http://127.0.0.1:' + address.port;
  try {
    await callback({ origin });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('first boot folder picker lists directory names inside the launch workspace only', async () => {
  const f = fixture();
  try {
    await withUnconfiguredServer(f.root, async ({ origin }) => {
      const selected = await fetch(origin + '/api/workspace/browse?path=' + encodeURIComponent(f.root));
      assert.equal(selected.status, 200);
      const payload = await selected.json();
      assert.equal(payload.path, f.root);
      assert.equal(payload.parent, null);
      assert.deepEqual(payload.directories.map((item) => item.name).sort(), ['Documents', 'Projects']);
      assert.ok(payload.directories.every((item) => item.path.startsWith(f.root + path.sep)));

      const outside = await fetch(origin + '/api/workspace/browse?path=' + encodeURIComponent(os.homedir()));
      assert.equal(outside.status, 200);

      const forbidden = await fetch(origin + '/api/workspace/browse?path=' + encodeURIComponent('/etc'));
      assert.equal(forbidden.status, 403);
    });
  } finally {
    f.cleanup();
  }
});

test('folder picker rejects symbolic-link directory selections', async () => {
  const f = fixture();
  try {
    const target = mkdtempSync(path.join(f.root, 'real-directory-'));
    const link = path.join(f.root, 'linked-directory');
    symlinkSync(target, link);
    await withUnconfiguredServer(f.root, async ({ origin }) => {
      const response = await fetch(origin + '/api/workspace/browse?path=' + encodeURIComponent(link));
      assert.equal(response.status, 400);
      const result = await response.json();
      assert.match(result.error, /symbolic link/i);
    });
  } finally {
    f.cleanup();
  }
});

test('folder browsing requires login after the first owner account is configured', async () => {
  const f = fixture();
  try {
    await withUnconfiguredServer(f.root, async ({ origin }) => {
      const setup = await fetch(origin + '/api/auth/setup', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'forge-picker',
          displayName: 'Workspace Picker',
          password: 'forge-picker-password-strong',
          confirmPassword: 'forge-picker-password-strong',
          settings: { workspacePath: f.root },
        }),
      });
      assert.equal(setup.status, 201);
      const anonymous = await fetch(origin + '/api/workspace/browse?path=' + encodeURIComponent(f.root));
      assert.equal(anonymous.status, 401);
    });
  } finally {
    f.cleanup();
  }
});
