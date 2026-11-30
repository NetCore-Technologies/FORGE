import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { comparePackageArchives, verifyReproduciblePackage } from '../scripts/check-reproducible-package.js';

test('reproducibility comparison accepts independently generated identical bytes', () => {
  const first = Buffer.from('identical npm archive bytes');
  const second = Buffer.from('identical npm archive bytes');
  const result = comparePackageArchives(first, second);
  assert.equal(result.ok, true);
  assert.equal(result.firstDigest, result.secondDigest);
  assert.equal(result.error, null);
});

test('reproducibility comparison rejects byte and size differences', () => {
  const result = comparePackageArchives(Buffer.from('archive one'), Buffer.from('archive two'));
  assert.equal(result.ok, false);
  assert.notEqual(result.firstDigest, result.secondDigest);
  assert.match(result.error, /different archive bytes/);
  assert.equal(comparePackageArchives(Buffer.alloc(0), Buffer.alloc(0)).ok, false);
});

test('reproducibility comparison requires byte buffers', () => {
  assert.equal(comparePackageArchives('not bytes', Buffer.from('x')).ok, false);
});

test('reproducible package runner disables inherited dry-run and writes two archive outputs', () => {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'forge-repro-test-'));
  let calls = 0;
  try {
    const report = verifyReproduciblePackage({
      root: '/fixture/project',
      temporaryRoot,
      run: (_command, args) => {
        calls += 1;
        assert.ok(args.includes('--ignore-scripts'));
        assert.ok(args.includes('--no-dry-run'));
        const destination = args[args.indexOf('--pack-destination') + 1];
        const filename = 'fixture-package-1.0.0.tgz';
        writeFileSync(path.join(destination, filename), Buffer.from('same deterministic archive'));
        return {
          status: 0,
          stdout: JSON.stringify([{ filename }]),
          stderr: '',
        };
      },
    });
    assert.equal(calls, 2);
    assert.equal(report.ok, true);
    assert.equal(report.filename, 'fixture-package-1.0.0.tgz');
    assert.equal(report.bytes, Buffer.byteLength('same deterministic archive'));
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('reproducible package runner rejects archives that differ between independent runs', () => {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'forge-repro-mismatch-'));
  let calls = 0;
  try {
    assert.throws(() => verifyReproduciblePackage({
      root: '/fixture/project',
      temporaryRoot,
      run: (_command, args) => {
        calls += 1;
        const destination = args[args.indexOf('--pack-destination') + 1];
        const filename = 'fixture-package-1.0.0.tgz';
        writeFileSync(path.join(destination, filename), Buffer.from('archive-' + calls));
        return { status: 0, stdout: JSON.stringify([{ filename }]), stderr: '' };
      },
    }), /different archive bytes/);
    assert.equal(calls, 2);
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});
