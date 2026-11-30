import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { checkLockfileIntegrity, inspectNpmLockfileIntegrity } from '../src/lockfile-integrity.js';

const NAME = '@forge/fixture';
const VERSION = '1.2.3';
const integrity = 'sha512-' + createHash('sha512').update('fixture tarball').digest('base64');

function manifest() {
  return { name: NAME, version: VERSION, dependencies: { '@scope/example': '^2.0.0' } };
}

function lockfile() {
  return {
    name: NAME, version: VERSION, lockfileVersion: 3, requires: true,
    packages: {
      '': { name: NAME, version: VERSION, dependencies: { '@scope/example': '^2.0.0' } },
      'node_modules/@scope/example': {
        name: '@scope/example', version: '2.1.0',
        resolved: 'https://registry.npmjs.org/@scope/example/-/example-2.1.0.tgz',
        integrity,
        dependencies: { 'nested-example': '^3.0.0' },
      },
      'node_modules/@scope/example/node_modules/nested-example': {
        name: 'nested-example', version: '3.1.0',
        resolved: 'https://registry.npmjs.org/nested-example/-/nested-example-3.1.0.tgz',
        integrity,
      },
    },
  };
}

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-lockfile-integrity-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest()));
  writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify(lockfile()));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('npm lockfile preflight accepts a consistent graph with SHA-512 integrity', () => {
  const result = inspectNpmLockfileIntegrity({ manifest: manifest(), lockfile: lockfile() });
  assert.deepEqual(result.errors, []);
  assert.equal(result.packageCount, 2);
  assert.equal(result.dependencyCount, 2);
});

test('npm lockfile preflight rejects manifest drift, unresolved edges and unsafe package paths', () => {
  const changedManifest = manifest();
  changedManifest.dependencies['@scope/example'] = '^9.0.0';
  const manifestResult = inspectNpmLockfileIntegrity({ manifest: changedManifest, lockfile: lockfile() });
  assert.ok(manifestResult.errors.some((message) => message.includes('root dependencies does not match')));

  const unresolved = lockfile();
  unresolved.packages['node_modules/@scope/example'].dependencies = { missing: '^1.0.0' };
  const unresolvedResult = inspectNpmLockfileIntegrity({ manifest: manifest(), lockfile: unresolved });
  assert.ok(unresolvedResult.errors.some((message) => message.includes('no compatible locked package entry')));

  const unsafe = lockfile();
  unsafe.packages['node_modules/../outside'] = { version: '1.0.0' };
  const unsafeResult = inspectNpmLockfileIntegrity({ manifest: manifest(), lockfile: unsafe });
  assert.ok(unsafeResult.errors.some((message) => message.includes('unsafe or malformed package path')));
});

test('npm lockfile preflight requires HTTPS tarballs and canonical strong integrity values', () => {
  const noIntegrity = lockfile();
  delete noIntegrity.packages['node_modules/@scope/example'].integrity;
  const noIntegrityResult = inspectNpmLockfileIntegrity({ manifest: manifest(), lockfile: noIntegrity });
  assert.ok(noIntegrityResult.errors.some((message) => message.includes('without an integrity digest')));

  const weak = lockfile();
  weak.packages['node_modules/@scope/example'].integrity = 'sha1-' + Buffer.alloc(20, 1).toString('base64');
  const weakResult = inspectNpmLockfileIntegrity({ manifest: manifest(), lockfile: weak });
  assert.ok(weakResult.errors.some((message) => message.includes('SHA-256')));

  const insecure = lockfile();
  insecure.packages['node_modules/@scope/example'].resolved =
    'http://registry.npmjs.org/@scope/example/-/example-2.1.0.tgz';
  const insecureResult = inspectNpmLockfileIntegrity({ manifest: manifest(), lockfile: insecure });
  assert.ok(insecureResult.errors.some((message) => message.includes('insecure HTTP')));
});

test('file-based preflight rejects missing and malformed lockfiles', () => {
  const f = fixture();
  try {
    const valid = checkLockfileIntegrity(f.root);
    assert.equal(valid.ok, true);
    assert.equal(valid.path, 'package-lock.json');

    writeFileSync(path.join(f.root, 'package-lock.json'), '{invalid');
    const malformed = checkLockfileIntegrity(f.root);
    assert.equal(malformed.ok, false);
    assert.ok(malformed.errors.some((message) => message.includes('not valid JSON')));

    rmSync(path.join(f.root, 'package-lock.json'));
    const missing = checkLockfileIntegrity(f.root);
    assert.equal(missing.ok, false);
    assert.ok(missing.errors.some((message) => message.includes('required')));
  } finally {
    f.cleanup();
  }
});

test('lockfile preflight refuses symbolic-link lockfiles', (t) => {
  const f = fixture();
  try {
    const link = path.join(f.root, 'package-lock.json');
    const target = path.join(f.root, 'lockfile-target.json');
    rmSync(link);
    writeFileSync(target, JSON.stringify(lockfile()));
    try {
      symlinkSync(target, link);
    } catch (cause) {
      if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOSYS'].includes(cause?.code)) {
        t.skip('The Windows runner does not permit symbolic-link creation.');
        return;
      }
      throw cause;
    }
    const result = checkLockfileIntegrity(f.root);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((message) => message.includes('symbolic link')));
  } finally {
    f.cleanup();
  }
});

test('the checked-in FORGE lockfile passes its integrity preflight', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = checkLockfileIntegrity(root);
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.equal(result.path, 'package-lock.json');
});
