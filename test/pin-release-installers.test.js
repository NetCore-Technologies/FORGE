import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pinReleaseInstallers } from '../scripts/pin-release-installers.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-release-installers-'));
  writeFileSync(path.join(root, 'forge-install.sh'), [
    '#!/usr/bin/env bash',
    'INSTALL_REF="${FORGE_INSTALL_REF:-latest/development}"',
    'printf "%s\\n" "$INSTALL_REF"',
    '',
  ].join('\n'), { mode: 0o755 });
  writeFileSync(path.join(root, 'forge-install.ps1'), [
    "$installRef = if ($env:FORGE_INSTALL_REF) { $env:FORGE_INSTALL_REF } else { 'latest/development' }",
    'Write-Output $installRef',
    '',
  ].join('\n'), { mode: 0o644 });
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('release installers default to the exact tag while preserving explicit user overrides', () => {
  const f = fixture();
  try {
    pinReleaseInstallers({ directory: f.root, tag: 'v0.0.1' });
    const shell = readFileSync(path.join(f.root, 'forge-install.sh'), 'utf8');
    const powershell = readFileSync(path.join(f.root, 'forge-install.ps1'), 'utf8');
    assert.match(shell, /INSTALL_REF="\$\{FORGE_INSTALL_REF:-v0\.0\.1\}"/);
    assert.match(powershell, /else \{ 'v0\.0\.1' \}/);
    assert.doesNotMatch(shell + powershell, /latest\/development/);
    assert.equal(lstatSync(path.join(f.root, 'forge-install.sh')).mode & 0o111, 0o111);
  } finally {
    f.cleanup();
  }
});

test('installer pinning rejects non-semver tags before modifying any installer', () => {
  const f = fixture();
  try {
    const before = readFileSync(path.join(f.root, 'forge-install.sh'), 'utf8');
    assert.throws(() => pinReleaseInstallers({ directory: f.root, tag: 'latest/development' }), /semantic-version/);
    assert.equal(readFileSync(path.join(f.root, 'forge-install.sh'), 'utf8'), before);
  } finally {
    f.cleanup();
  }
});

test('installer pinning validates both source files before writing either one', () => {
  const f = fixture();
  try {
    const shell = path.join(f.root, 'forge-install.sh');
    const powershell = path.join(f.root, 'forge-install.ps1');
    const before = readFileSync(shell, 'utf8');
    writeFileSync(powershell, 'Write-Output "missing default"\n');
    assert.throws(() => pinReleaseInstallers({ directory: f.root, tag: 'v0.0.1' }), /exactly one development-ref default/);
    assert.equal(readFileSync(shell, 'utf8'), before);
  } finally {
    f.cleanup();
  }
});

test('installer pinning rejects symlinked installer inputs', (t) => {
  const f = fixture();
  try {
    const target = path.join(f.root, 'real.ps1');
    const link = path.join(f.root, 'forge-install.ps1');
    const original = readFileSync(link, 'utf8');
    writeFileSync(target, original);
    rmSync(link);
    symlinkSync(target, link);
    assert.throws(() => pinReleaseInstallers({ directory: f.root, tag: 'v0.0.1' }), /non-symlink/);
  } finally {
    f.cleanup();
  }
});
