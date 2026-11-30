import test from 'node:test';
import assert from 'node:assert/strict';
import { comparePackageArchives } from '../scripts/check-reproducible-package.js';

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
