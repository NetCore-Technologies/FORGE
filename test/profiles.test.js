import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { readRegularFile } from '../src/safe-fs.js';
import path from 'node:path';
import {
  deleteExecutionProfile, getExecutionProfile, listExecutionProfiles, saveExecutionProfile,
} from '../src/profiles.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-profiles-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const discovered = ['node:lint', 'node:test', 'python:tests'];

test('named execution profiles persist bounded settings and discovered check IDs', () => {
  const f = fixture();
  try {
    const saved = saveExecutionProfile(f.root, {
      name: 'pre-merge',
      description: 'Run fast checks before a merge.',
      profile: 'quick',
      timeoutSeconds: 90,
      retries: 1,
      concurrency: 2,
      only: ['node:lint', 'node:test'],
    }, { availableChecks: discovered });
    assert.equal(saved.name, 'pre-merge');
    assert.equal(saved.profile, 'quick');
    assert.equal(saved.timeoutSeconds, 90);
    assert.equal(saved.concurrency, 2);
    assert.deepEqual(saved.only, ['node:lint', 'node:test']);
    assert.equal(getExecutionProfile(f.root, 'pre-merge').description, 'Run fast checks before a merge.');
    assert.deepEqual(listExecutionProfiles(f.root).map((item) => item.name), ['pre-merge']);

    const file = path.join(f.root, '.forge', 'profiles.json');
    const stored = JSON.parse(readRegularFile(file, {
      label: 'Stored execution profiles',
      minBytes: 1,
      maxBytes: 64 * 1024,
      encoding: 'utf8',
    }));
    const stat = lstatSync(file);
    assert.equal(stat.isFile(), true);
    if (process.platform !== 'win32') assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(stored.version, 1);
    assert.equal(stored.profiles.length, 1);

    const updated = saveExecutionProfile(f.root, {
      name: 'pre-merge',
      description: 'Updated plan',
      profile: 'standard',
      timeoutSeconds: 180,
      retries: 0,
      concurrency: 4,
      only: ['python:tests'],
    }, { availableChecks: discovered });
    assert.equal(updated.createdAt, saved.createdAt);
    assert.notEqual(updated.updatedAt, saved.updatedAt);
    assert.equal(updated.concurrency, 4);
    assert.deepEqual(listExecutionProfiles(f.root)[0].only, ['python:tests']);

    assert.deepEqual(deleteExecutionProfile(f.root, 'pre-merge'), { deleted: true, name: 'pre-merge' });
    assert.deepEqual(listExecutionProfiles(f.root), []);
    assert.throws(() => getExecutionProfile(f.root, 'pre-merge'), /not found/);
  } finally {
    f.cleanup();
  }
});

test('execution profiles reject unsafe names, settings, duplicates and undiscovered checks', () => {
  const f = fixture();
  try {
    const valid = { name: 'valid', profile: 'quick', timeoutSeconds: 30, retries: 0, only: ['node:test'] };
    for (const patch of [
      { name: '../escape' },
      { name: 'with space' },
      { profile: 'unknown' },
      { timeoutSeconds: 0 },
      { retries: 4 },
      { concurrency: 0 },
      { concurrency: 9 },
      { only: [] },
      { only: ['node:test', 'node:test'] },
      { only: ['../../etc/passwd'] },
      { only: ['python:unknown'] },
    ]) {
      assert.throws(() => saveExecutionProfile(f.root, { ...valid, ...patch }, {
        availableChecks: discovered,
      }));
    }
    assert.throws(() => deleteExecutionProfile(f.root, '../escape'), /Profile name/);
  } finally {
    f.cleanup();
  }
});

test('profile store refuses symlinked workspace state and symlinked profile files', { skip: process.platform === 'win32' }, () => {
  const f = fixture();
  try {
    const outside = mkdtempSync(path.join(os.tmpdir(), 'forge-profiles-outside-'));
    symlinkSync(outside, path.join(f.root, '.forge'));
    assert.throws(() => listExecutionProfiles(f.root), /real directory|symbolic link/);
    rmSync(path.join(f.root, '.forge'));
    mkdirSync(path.join(f.root, '.forge'));
    writeFileSync(path.join(outside, 'profiles.json'), '{"version":1,"profiles":[]}');
    symlinkSync(path.join(outside, 'profiles.json'), path.join(f.root, '.forge', 'profiles.json'));
    assert.throws(() => listExecutionProfiles(f.root), /symbolic link|ELOOP/);
    rmSync(outside, { recursive: true, force: true });
  } finally {
    f.cleanup();
  }
});

test('legacy execution profiles default to one worker without changing their stored schema', () => {
  const f = fixture();
  try {
    saveExecutionProfile(f.root, {
      name: 'legacy',
      profile: 'quick',
      only: ['node:test'],
    }, { availableChecks: discovered });
    const file = path.join(f.root, '.forge', 'profiles.json');
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    delete stored.profiles[0].concurrency;
    writeFileSync(file, JSON.stringify(stored));
    assert.equal(getExecutionProfile(f.root, 'legacy').concurrency, 1);
    assert.equal(listExecutionProfiles(f.root)[0].concurrency, 1);
  } finally {
    f.cleanup();
  }
});
