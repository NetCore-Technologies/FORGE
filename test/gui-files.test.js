import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-files-'));
  mkdirSync(path.join(root, 'src'));
  mkdirSync(path.join(root, 'node_modules', 'example'), { recursive: true });
  mkdirSync(path.join(root, '.forge'));
  writeFileSync(path.join(root, 'README.md'), '# File explorer fixture\n');
  writeFileSync(path.join(root, 'src', 'app.js'), 'export const value = 1;\n');
  writeFileSync(path.join(root, '.env'), 'TOKEN=do-not-disclose\n');
  writeFileSync(path.join(root, 'node_modules', 'example', 'index.js'), 'module.exports = 1;');
  writeFileSync(path.join(root, '.forge', 'policy.json'), '{"default":"deny"}');
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withServer(projectRoot, callback) {
  const stateDirectory = path.join(projectRoot, '.forge-gui-files-auth');
  const server = createGuiServer(projectRoot, { stateDirectory });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const origin = 'http://127.0.0.1:' + address.port;
  try {
    const setup = await fetch(origin + '/api/auth/setup', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'forge-file-owner',
        displayName: 'File Owner',
        password: 'forge-file-owner-password',
        confirmPassword: 'forge-file-owner-password',
        settings: { workspacePath: projectRoot },
      }),
    });
    assert.equal(setup.status, 201);
    const cookie = String(setup.headers.get('set-cookie') || '').split(';', 1)[0];
    const request = (route, options = {}) => fetch(origin + route, {
      ...options,
      headers: { ...(options.headers || {}), Cookie: cookie },
    });
    await callback({ origin, request, cookie });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('workspace explorer lists safe files and blocks credentials, generated output and symlinks', async () => {
  const f = fixture();
  try {
    const link = path.join(f.root, 'src', 'linked.js');
    symlinkSync(path.join(f.root, 'src', 'app.js'), link);
    await withServer(f.root, async ({ origin, request }) => {
      const anonymous = await fetch(origin + '/api/files');
      assert.equal(anonymous.status, 401);

      const response = await request('/api/files');
      assert.equal(response.status, 200);
      const listing = await response.json();
      const rootNames = listing.files.map((item) => item.name);
      assert.ok(rootNames.includes('README.md'));
      assert.ok(!rootNames.includes('.env'));
      assert.ok(!rootNames.includes('secrets.json'));
      assert.ok(!listing.directories.some((item) => ['node_modules', '.forge'].includes(item.name)));

      const source = await request('/api/files?path=src');
      assert.equal(source.status, 200);
      const sourceListing = await source.json();
      assert.ok(sourceListing.files.some((item) => item.name === 'app.js'));
      assert.ok(!sourceListing.files.some((item) => item.name === 'linked.js'));
      assert.equal(sourceListing.parent, '');

      const hiddenEnv = await request('/api/files/read?path=.env');
      assert.equal(hiddenEnv.status, 403);
      const linked = await request('/api/files/read?path=src%2Flinked.js');
      assert.equal(linked.status, 403);
      const traversal = await request('/api/files/read?path=..%2Foutside.txt');
      assert.equal(traversal.status, 403);
      const absolute = await request('/api/files/read?path=%2Fetc%2Fpasswd');
      assert.equal(absolute.status, 400);
    });
  } finally {
    f.cleanup();
  }
});

test('file edit preview is non-mutating and save requires confirmation plus a fresh hash', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const opened = await request('/api/files/read?path=src%2Fapp.js');
      assert.equal(opened.status, 200);
      const file = await opened.json();
      assert.equal(file.content, 'export const value = 1;\n');
      assert.equal(file.sha256, createHash('sha256').update(file.content).digest('hex'));

      const content = 'export const value = 2;\n';
      const preview = await request('/api/files/preview', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: file.path, content, expectedSha256: file.sha256 }),
      });
      assert.equal(preview.status, 200);
      const proposed = await preview.json();
      assert.equal(proposed.unchanged, false);
      assert.ok(proposed.diff.includes('-export const value = 1;'));
      assert.ok(proposed.diff.includes('+export const value = 2;'));
      assert.equal(readFileSync(path.join(f.root, 'src', 'app.js'), 'utf8'), file.content);

      const unconfirmed = await request('/api/files/save', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: file.path, content, expectedSha256: file.sha256, confirmed: false,
        }),
      });
      assert.equal(unconfirmed.status, 400);

      writeFileSync(path.join(f.root, 'src', 'app.js'), 'export const value = 3;\n');
      const stale = await request('/api/files/save', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: file.path, content, expectedSha256: file.sha256, confirmed: true,
        }),
      });
      assert.equal(stale.status, 409);
      assert.equal(readFileSync(path.join(f.root, 'src', 'app.js'), 'utf8'), 'export const value = 3;\n');

      const latest = await request('/api/files/read?path=src%2Fapp.js');
      const fresh = await latest.json();
      const saved = await request('/api/files/save', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: fresh.path,
          content,
          expectedSha256: fresh.sha256,
          confirmed: true,
        }),
      });
      assert.equal(saved.status, 200);
      const result = await saved.json();
      assert.equal(result.saved, true);
      assert.equal(result.file.content, content);
      assert.equal(result.file.sha256, createHash('sha256').update(content).digest('hex'));
      assert.equal(readFileSync(path.join(f.root, 'src', 'app.js'), 'utf8'), content);
    });
  } finally {
    f.cleanup();
  }
});

test('text editor rejects binary and oversized files before reading content', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'image.bin'), Buffer.from([0, 1, 2, 3, 4]));
    writeFileSync(path.join(f.root, 'large.txt'), Buffer.alloc(512 * 1024 + 1, 65));
    await withServer(f.root, async ({ request }) => {
      const binary = await request('/api/files/read?path=image.bin');
      assert.equal(binary.status, 415);
      const large = await request('/api/files/read?path=large.txt');
      assert.equal(large.status, 413);
    });
  } finally {
    f.cleanup();
  }
});
