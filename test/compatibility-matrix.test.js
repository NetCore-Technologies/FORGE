import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  checkCompatibilityPage,
  inspectCompatibilityMatrix,
  renderCompatibilityMatrix,
  writeCompatibilityPage,
} from '../scripts/compatibility-matrix.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(path.join(root, relative), 'utf8');
const matrix = JSON.parse(read('support/compatibility.json'));
const evidence = () => ({
  packageManifest: JSON.parse(read('package.json')),
  ciWorkflow: read('.github/workflows/ci.yml'),
  packagingWorkflow: read('.github/workflows/packaging-validation.yml'),
  dockerfile: read('Dockerfile'),
  containerWorkflow: read('.github/workflows/container-publish.yml'),
  posixInstaller: read('scripts/install.sh'),
  windowsInstaller: read('scripts/install.ps1'),
  debBuilder: read('scripts/build-deb.sh'),
  installationGuide: read('docs/INSTALLATION.md'),
  releaseGuide: read('docs/RELEASES.md'),
});

function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'forge-compatibility-'));
  return { directory, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}

test('compatibility contract matches package engines, platform static CI, installers, packages and OCI workflow', () => {
  assert.deepEqual(inspectCompatibilityMatrix(matrix, evidence()), []);
  assert.equal(matrix.runtime.minimumNodeVersion, '22.14.0');
  assert.deepEqual(matrix.runtime.ciTestedMajors, [22, 24]);
  assert.deepEqual(matrix.containers.platforms, ['linux/amd64', 'linux/arm64']);
});

test('compatibility contract rejects runtime version drift and incomplete CI coverage', () => {
  const input = evidence();
  const unsafePackaging = {
    ...input,
    ciWorkflow: input.ciWorkflow.replaceAll('npm pack --ignore-scripts --dry-run', 'npm pack --dry-run'),
  };
  assert.ok(inspectCompatibilityMatrix(matrix, unsafePackaging)
    .some((message) => message.includes('Cross-platform static evidence')));
  const input = evidence();
  const changedRuntime = JSON.parse(JSON.stringify(matrix));
  changedRuntime.runtime.minimumNodeVersion = '20.0.0';
  assert.ok(inspectCompatibilityMatrix(changedRuntime, input)
    .some((message) => message.includes('runtime minimum must remain Node.js 22.14.0')));
  const missingNode = { ...input, ciWorkflow: input.ciWorkflow.replace('node: [22, 24]', 'node: [22]') };
  assert.ok(inspectCompatibilityMatrix(matrix, missingNode)
    .some((message) => message.includes('CI Node.js matrix must match')));
  const wrongEngine = {
    ...input,
    packageManifest: { ...input.packageManifest, engines: { node: '>=20.0.0' } },
  };
  assert.ok(inspectCompatibilityMatrix(matrix, wrongEngine)
    .some((message) => message.includes('does not match package.json engines.node')));
  const wrongInstaller = {
    ...input,
    windowsInstaller: input.windowsInstaller.replaceAll('22.14.0', '20.0.0'),
  };
  assert.ok(inspectCompatibilityMatrix(matrix, wrongInstaller)
    .some((message) => message.includes('Windows installer minimum Node.js version')));
});

test('compatibility contract rejects false Windows, Debian and APT support claims', () => {
  const input = evidence();
  const windowsEvidence = {
    ...input,
    packagingWorkflow: input.packagingWorkflow.replace('windows-latest', 'ubuntu-latest'),
  };
  assert.ok(inspectCompatibilityMatrix(matrix, windowsEvidence)
    .some((message) => message.includes('Windows compatibility evidence')));
  const noApt = { ...matrix, distributions: { ...matrix.distributions, publicApt: 'published' } };
  assert.ok(inspectCompatibilityMatrix(noApt, input)
    .some((message) => message.includes('Public APT availability must remain not-active')));
  const wrongArch = { ...matrix, platforms: {
    ...matrix.platforms,
    'debian-package': { ...matrix.platforms['debian-package'], architecture: 'amd64' },
  } };
  assert.ok(inspectCompatibilityMatrix(wrongArch, input)
    .some((message) => message.includes('Architecture: all candidate validation')));
});

test('compatibility contract rejects an OCI architecture or image base that is not built', () => {
  const input = evidence();
  const wrongArch = { ...matrix, containers: {
    ...matrix.containers, platforms: ['linux/amd64'],
  } };
  assert.ok(inspectCompatibilityMatrix(wrongArch, input)
    .some((message) => message.includes('linux/amd64 and linux/arm64')));
  const wrongBase = { ...input, dockerfile: input.dockerfile.replace('node:24-alpine', 'node:20-alpine') };
  assert.ok(inspectCompatibilityMatrix(matrix, wrongBase)
    .some((message) => message.includes('Dockerfile Node image base')));
});

test('compatibility documentation renders documented-versus-tested distinctions', () => {
  const output = renderCompatibilityMatrix(matrix);
  assert.match(output, /static-ci-verified/);
  assert.match(output, /installer-syntax-verified/);
  assert.match(output, /candidate-verified/);
  assert.match(output, /development image publication does not constitute a stable FORGE release/);
  assert.match(output, /The npm package is configured but not yet published/);
});

test('compatibility page writes atomically, detects drift and rejects symlinks', () => {
  const f = fixture();
  try {
    const target = path.join(f.directory, 'COMPATIBILITY.md');
    const content = '# Compatibility\n';
    writeCompatibilityPage(target, content);
    assert.equal(readFileSync(target, 'utf8'), content);
    assert.equal(checkCompatibilityPage(target, content).ok, true);
    assert.equal(checkCompatibilityPage(target, '# Stale\n').ok, false);
    const outside = path.join(f.directory, 'outside.md');
    writeFileSync(outside, content);
    const link = path.join(f.directory, 'link.md');
    symlinkSync(outside, link);
    assert.throws(() => writeCompatibilityPage(link, '# Unsafe\n'), /non-symlink/);
  } finally {
    f.cleanup();
  }
});

test('compatibility CLI verifies generated documentation and rejects unsafe flags', () => {
  const script = path.join(root, 'scripts', 'compatibility-matrix.js');
  const checked = spawnSync(process.execPath, [script, '--check'], {
    cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true, shell: false,
  });
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /Compatibility matrix is current: 4 platform entries/);
  const invalid = spawnSync(process.execPath, [script, '--check', '--write'], {
    cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true, shell: false,
  });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /cannot be combined/);
  const traversal = spawnSync(process.execPath, [script, '--check', '--registry', '../outside.json'], {
    cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true, shell: false,
  });
  assert.equal(traversal.status, 1);
  assert.match(traversal.stderr, /must stay inside the FORGE repository/);
});
