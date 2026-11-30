import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildGui } from '../scripts/build.js';

function createGuiFixture(root) {
  const assets = path.join(root, 'ui', 'assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(path.join(root, 'ui', 'dev.js'), 'Development entry point; never ship.\\n');
  writeFileSync(
    path.join(root, 'ui', 'index.html'),
    '<link rel="stylesheet" href="/assets/dashboard.css">'
      + '<script src="/assets/dashboard.js"></script>'
      + '<img src="/assets/forge-mark.svg">',
  );
  writeFileSync(path.join(assets, 'dashboard.css'), 'body { display: block; }\n');
  writeFileSync(path.join(assets, 'dashboard.js'), 'globalThis.forgeGuiReady = true;\n');
  writeFileSync(path.join(assets, 'forge-mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n');
}

test('production GUI build emits deterministic SHA-256 manifests and copies every asset', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-build-'));
  try {
    createGuiFixture(root);
    const first = buildGui({ projectRoot: root });
    const manifestPath = path.join(root, 'build', 'ui', 'asset-manifest.json');
    const firstBytes = readFileSync(manifestPath, 'utf8');
    const second = buildGui({ projectRoot: root });
    const secondBytes = readFileSync(manifestPath, 'utf8');

    assert.deepEqual(second, first);
    assert.equal(secondBytes, firstBytes);
    assert.deepEqual(first.files.map((file) => file.path), [
      'assets/dashboard.css',
      'assets/dashboard.js',
      'assets/forge-mark.svg',
      'index.html',
    ]);
    assert.equal(first.files.some((file) => file.path === 'dev.js'), false);
    assert.equal(existsSync(path.join(root, 'build', 'ui', 'dev.js')), false);
    for (const asset of first.files) {
      assert.match(asset.sha256, /^[a-f0-9]{64}$/);
      assert.equal(
        readFileSync(path.join(root, 'build', 'ui', ...asset.path.split('/'))).length,
        asset.bytes,
      );
    }
    assert.equal(readFileSync(path.join(root, 'build', 'ui', 'assets', 'dashboard.js'), 'utf8'),
      'globalThis.forgeGuiReady = true;\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('failed GUI builds preserve the previously installed production assets', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-build-failure-'));
  try {
    mkdirSync(path.join(root, 'ui'), { recursive: true });
    writeFileSync(path.join(root, 'ui', 'index.html'), '<html></html>');
    mkdirSync(path.join(root, 'build', 'ui'), { recursive: true });
    writeFileSync(path.join(root, 'build', 'ui', 'sentinel.txt'), 'previous build');
    assert.throws(() => buildGui({ projectRoot: root }), /Required GUI asset is missing/);
    assert.equal(
      readFileSync(path.join(root, 'build', 'ui', 'sentinel.txt'), 'utf8'),
      'previous build',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
