import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyUpdate, checkForUpdates, detectInstallation } from '../src/update.js';
import { writeInstallMetadata } from '../scripts/write-install-metadata.js';

function fixture({ nested = false } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-update-test-'));
  const packageRoot = nested
    ? path.join(root, 'node_modules', '@netcore-technologies', 'forge')
    : root;
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(path.join(packageRoot, 'package.json'), JSON.stringify({
    name: '@netcore-technologies/forge', version: '1.0.0',
  }));
  return { root, packageRoot, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function fakeResponse(value) {
  return { ok: true, status: 200, json: async () => value };
}

test('installer metadata records the chosen channel, commit and prefix', () => {
  const f = fixture({ nested: true });
  try {
    const commit = 'a'.repeat(40);
    const metadata = writeInstallMetadata({
      packageRoot: f.packageRoot,
      source: 'installer',
      ref: 'latest/development',
      commit,
      prefix: '/home/forge/.local',
    });
    assert.equal(metadata.channel, 'development');
    assert.equal(metadata.commit, commit);
    assert.equal(metadata.prefix, '/home/forge/.local');
    const detected = detectInstallation({ packageRoot: f.packageRoot });
    assert.equal(detected.source, 'installer');
    assert.equal(detected.channel, 'development');
    assert.equal(detected.ref, 'latest/development');
    assert.equal(detected.managed, true);
  } finally { f.cleanup(); }
});

test('stable update checks compare release versions, not release target labels', async () => {
  const f = fixture();
  try {
    writeInstallMetadata({
      packageRoot: f.packageRoot, source: 'installer', ref: 'v1.0.0',
      commit: 'a'.repeat(40), prefix: '/home/forge/.local',
    });
    const status = await checkForUpdates({
      packageRoot: f.packageRoot,
      fetchImplementation: async (url) => {
        assert.match(url, /releases\\/latest$/);
        return fakeResponse({ tag_name: 'v1.1.0', target_commitish: 'main' });
      },
    });
    assert.equal(status.installation.channel, 'stable');
    assert.equal(status.updateAvailable, true);
    assert.equal(status.target.version, '1.1.0');
  } finally { f.cleanup(); }
});

test('beta and development update checks follow their recorded branch commit', async () => {
  const f = fixture();
  try {
    writeInstallMetadata({
      packageRoot: f.packageRoot, source: 'installer', ref: 'latest/beta',
      commit: 'a'.repeat(40), prefix: '/home/forge/.local',
    });
    const status = await checkForUpdates({
      packageRoot: f.packageRoot,
      fetchImplementation: async (url) => {
        assert.match(url, /commits\\/latest%2Fbeta$/);
        return fakeResponse({ sha: 'b'.repeat(40) });
      },
    });
    assert.equal(status.installation.channel, 'beta');
    assert.equal(status.target.ref, 'latest/beta');
    assert.equal(status.updateAvailable, true);
  } finally { f.cleanup(); }
});

test('npm-managed installs query the npm registry and retain package-manager updates', async () => {
  const f = fixture({ nested: true });
  const calls = [];
  const spawn = (command, args) => {
    calls.push({ command, args });
    return { status: 0, stdout: '"1.2.0"\\n', stderr: '' };
  };
  try {
    const detected = detectInstallation({ packageRoot: f.packageRoot });
    assert.equal(detected.source, 'npm');
    assert.equal(detected.prefix, f.root);
    const status = await checkForUpdates({ packageRoot: f.packageRoot, spawn });
    assert.equal(status.target.version, '1.2.0');
    assert.equal(status.updateAvailable, true);
    await applyUpdate({ status, spawn });
    assert.ok(calls.some((call) => call.command === 'npm'
      && call.args[0] === 'install' && call.args.includes('@netcore-technologies/forge@latest')));
  } finally { f.cleanup(); }
});

test('APT package updates use apt-cache candidates and the system package manager', async () => {
  const f = fixture();
  const calls = [];
  const spawn = (command, args) => {
    calls.push({ command, args });
    return {
      status: 0,
      stdout: args[0] === 'policy'
        ? 'forge:\\n  Installed: 1.0.0\\n  Candidate: 1.1.0\\n'
        : '',
      stderr: '',
    };
  };
  try {
    writeInstallMetadata({ packageRoot: f.packageRoot, source: 'apt', ref: 'stable', prefix: '/usr' });
    const status = await checkForUpdates({ packageRoot: f.packageRoot, spawn });
    assert.equal(status.installation.source, 'apt');
    assert.equal(status.updateAvailable, true);
    await applyUpdate({ status, spawn });
    assert.ok(calls.some((call) => call.args.includes('--only-upgrade') && call.args.includes('forge')));
  } finally { f.cleanup(); }
});

test('source checkouts are updated only from a clean official FORGE remote', async () => {
  const f = fixture();
  const calls = [];
  mkdirSync(path.join(f.packageRoot, '.git'));
  const spawn = (command, args) => {
    calls.push(args);
    if (args.includes('remote') && args.includes('get-url')) {
      return { status: 0, stdout: 'https://github.com/NetCore-Technologies/FORGE.git\\n', stderr: '' };
    }
    if (args.includes('branch') && args.includes('--show-current')) {
      return { status: 0, stdout: 'latest/development\\n', stderr: '' };
    }
    if (args.includes('rev-parse')) return { status: 0, stdout: 'a'.repeat(40) + '\\n', stderr: '' };
    if (args.includes('status')) return { status: 0, stdout: '', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  try {
    const installation = detectInstallation({ packageRoot: f.packageRoot, spawn });
    assert.equal(installation.source, 'source');
    assert.equal(installation.managed, true);
    const status = {
      updateAvailable: true, target: { ref: 'latest/development' },
      installation,
    };
    const result = await applyUpdate({ status, packageRoot: f.packageRoot, spawn });
    assert.equal(result.updated, true);
    assert.ok(calls.some((args) => args.includes('--ff-only')));
  } finally { f.cleanup(); }
});

test('dirty or untrusted source checkouts are not updated', async () => {
  const f = fixture();
  mkdirSync(path.join(f.packageRoot, '.git'));
  const spawn = (command, args) => {
    if (args.includes('remote') && args.includes('get-url')) {
      return { status: 0, stdout: 'https://github.com/NetCore-Technologies/FORGE.git', stderr: '' };
    }
    if (args.includes('branch') && args.includes('--show-current')) {
      return { status: 0, stdout: 'latest/development', stderr: '' };
    }
    if (args.includes('rev-parse')) return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
    if (args.includes('status')) return { status: 0, stdout: ' M src/cli.js', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  try {
    const installation = detectInstallation({ packageRoot: f.packageRoot, spawn });
    await assert.rejects(applyUpdate({
      status: { updateAvailable: true, target: { ref: 'latest/development' }, installation },
      packageRoot: f.packageRoot, spawn,
    }), /local changes/);
  } finally { f.cleanup(); }
});

test('unknown installation paths remain unsupported', () => {
  const f = fixture();
  try {
    const status = detectInstallation({ packageRoot: f.packageRoot });
    assert.equal(status.source, 'unknown');
    assert.equal(status.managed, false);
  } finally { f.cleanup(); }
});
