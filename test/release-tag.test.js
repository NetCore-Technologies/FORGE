import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSemanticVersions, inspectSignedTagEvidence, inspectVersionMonotonicity, verifyReleaseTag } from '../scripts/verify-release-tag.js';

const fingerprint = 'A'.repeat(40);

test('signed annotated tag evidence requires matching version and pinned signer', () => {
  const result = inspectSignedTagEvidence({
    tagName: 'v0.1.0',
    packageVersion: '0.1.0',
    objectType: 'tag',
    signatureValid: true,
    signerFingerprint: fingerprint,
    expectedFingerprint: fingerprint,
  });
  assert.equal(result.ok, true);
  assert.equal(result.annotated, true);
  assert.equal(result.signed, true);
});

test('release tag evidence rejects lightweight, unsigned, mismatched and unpinned tags', () => {
  const base = {
    tagName: 'v0.1.0',
    packageVersion: '0.1.0',
    signatureValid: true,
    signerFingerprint: fingerprint,
    expectedFingerprint: fingerprint,
  };
  assert.ok(inspectSignedTagEvidence({ ...base, objectType: 'commit' }).errors.some((error) => /annotated/.test(error)));
  assert.ok(inspectSignedTagEvidence({ ...base, objectType: 'tag', signatureValid: false }).errors.some((error) => /signature/.test(error)));
  assert.ok(inspectSignedTagEvidence({ ...base, objectType: 'tag', packageVersion: '0.2.0' }).errors.some((error) => /does not match/.test(error)));
  assert.ok(inspectSignedTagEvidence({ ...base, objectType: 'tag', expectedFingerprint: '' }).errors.some((error) => /pinned/.test(error)));
  assert.ok(inspectSignedTagEvidence({ ...base, objectType: 'tag', signerFingerprint: 'B'.repeat(40) }).errors.some((error) => /unexpected key/.test(error)));
});

test('tag verification requires ancestry to the pinned stable base without invoking a shell', () => {
  const calls = [];
  const result = verifyReleaseTag({
    tagName: 'v0.1.0',
    packageVersion: '0.1.0',
    expectedFingerprint: fingerprint,
    baseRef: 'refs/remotes/origin/main',
    cwd: '/repo',
    run: (command, args, options) => {
      calls.push({ command, args, options });
      if (args[0] === 'cat-file') return { status: 0, stdout: 'tag\n', stderr: '' };
      if (args[0] === 'verify-tag') return { status: 0, stdout: '', stderr: '[GNUPG:] VALIDSIG ' + fingerprint + ' 1234567890 0 4 0 1 10 00\n' };
      if (args[0] === 'rev-parse' && args[2] === 'refs/tags/v0.1.0^{commit}') return { status: 0, stdout: 'a'.repeat(40) + '\n', stderr: '' };
      if (args[0] === 'rev-parse' && args[2] === 'refs/remotes/origin/main^{commit}') return { status: 0, stdout: 'b'.repeat(40) + '\n', stderr: '' };
      if (args[0] === 'merge-base') return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'tag') return { status: 0, stdout: ['v0.1.0-rc.1'].join(String.fromCharCode(10)), stderr: '' };
      throw new Error('Unexpected git invocation: ' + args.join(' '));
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.ancestryVerified, true);
  assert.equal(result.baseRef, 'refs/remotes/origin/main');
  assert.equal(result.latestPreviousTag, 'v0.1.0-rc.1');
  assert.equal(result.versionMonotonicityPassed, true);
  assert.deepEqual(calls.map((call) => call.args[0]), ['cat-file', 'verify-tag', 'rev-parse', 'rev-parse', 'merge-base', 'tag']);
  assert.deepEqual(calls.at(-1).args, ['merge-base', '--is-ancestor', 'a'.repeat(40), 'b'.repeat(40)]);
  assert.ok(calls.every((call) => call.command === 'git' && call.options.shell === false));
});

test('tag verifier rejects a correctly signed commit that is not merged into main', () => {
  const calls = [];
  const result = verifyReleaseTag({
    tagName: 'v0.1.0',
    packageVersion: '0.1.0',
    expectedFingerprint: fingerprint,
    baseRef: 'refs/remotes/origin/main',
    run: (_command, args) => {
      calls.push(args[0]);
      if (args[0] === 'cat-file') return { status: 0, stdout: 'tag\n', stderr: '' };
      if (args[0] === 'verify-tag') return { status: 0, stdout: '', stderr: '[GNUPG:] VALIDSIG ' + fingerprint + ' 1234567890 0 4 0 1 10 00\n' };
      if (args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40) + '\n', stderr: '' };
      if (args[0] === 'merge-base') return { status: 1, stdout: '', stderr: '' };
      throw new Error('Unexpected command');
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.ancestryVerified, false);
  assert.ok(result.errors.some((error) => /ancestor of the stable release base/.test(error)));
  assert.deepEqual(calls, ['cat-file', 'verify-tag', 'rev-parse', 'rev-parse', 'merge-base']);
});

test('tag verifier rejects unsafe stable base refs before invoking git', () => {
  for (const baseRef of ['', '--upload-pack=evil', 'refs/remotes/origin/../attacker', 'refs/tags/v0.1.0']) {
    let calls = 0;
    const result = verifyReleaseTag({
      tagName: 'v0.1.0',
      packageVersion: '0.1.0',
      expectedFingerprint: fingerprint,
      baseRef,
      run: () => { calls += 1; return { status: 0, stdout: 'tag' }; },
    });
    assert.equal(result.ok, false);
    assert.equal(calls, 0);
    assert.ok(result.errors.some((error) => /stable release base|stable release base ref/.test(error)));
  }
});

test('tag verifier rejects invalid tags before invoking git', () => {
  let calls = 0;
  const result = verifyReleaseTag({
    tagName: '--upload-pack=evil',
    packageVersion: '0.1.0',
    expectedFingerprint: fingerprint,
    run: () => { calls += 1; return { status: 0, stdout: 'tag' }; },
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 0);
  assert.ok(result.errors.some((error) => /v-prefixed semantic/.test(error)));
});

test('tag verifier rejects lightweight refs before signature verification', () => {
  const calls = [];
  const result = verifyReleaseTag({
    tagName: 'v0.1.0',
    packageVersion: '0.1.0',
    expectedFingerprint: fingerprint,
    run: (_command, args) => {
      calls.push(args[0]);
      return { status: 0, stdout: 'commit\n', stderr: '' };
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(calls, ['cat-file']);
  assert.ok(result.errors.some((error) => /annotated/.test(error)));
});


test('semantic version comparison handles numeric cores and prerelease precedence', () => {
  assert.equal(compareSemanticVersions('0.10.0', '0.9.99'), 1);
  assert.equal(compareSemanticVersions('0.1.0', '0.1.0-rc.2'), 1);
  assert.equal(compareSemanticVersions('0.1.0-rc.2', '0.1.0-rc.10'), -1);
  assert.equal(compareSemanticVersions('0.1.0-beta.2', '0.1.0-beta.1'), 1);
  assert.equal(compareSemanticVersions('0.1.0+build.2', '0.1.0+build.1'), 0);
  assert.throws(() => compareSemanticVersions('v1.0', '1.0.0'), /valid semantic versions/);
});

test('release version monotonicity requires a version newer than all tags merged into main', () => {
  const accepted = inspectVersionMonotonicity({
    tagName: 'v0.2.0',
    previousTags: ['v0.1.0', 'v0.1.1-rc.2', 'not-a-version', 'v0.2.0'],
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.latestPreviousTag, 'v0.1.1-rc.2');
  const same = inspectVersionMonotonicity({ tagName: 'v0.1.0', previousTags: ['v0.1.0', 'v0.1.1'] });
  assert.equal(same.ok, false);
  assert.ok(same.errors.some((error) => /strictly newer/.test(error)));
  const lower = inspectVersionMonotonicity({ tagName: 'v0.1.0-beta.1', previousTags: ['v0.1.0-rc.2'] });
  assert.equal(lower.ok, false);
});

test('tag verification rejects a release version that is not newer than main release tags', () => {
  const calls = [];
  const result = verifyReleaseTag({
    tagName: 'v0.1.0',
    packageVersion: '0.1.0',
    expectedFingerprint: fingerprint,
    baseRef: 'refs/remotes/origin/main',
    run: (_command, args) => {
      calls.push(args);
      if (args[0] === 'cat-file') return { status: 0, stdout: 'tag\n', stderr: '' };
      if (args[0] === 'verify-tag') return { status: 0, stdout: '', stderr: '[GNUPG:] VALIDSIG ' + fingerprint + ' 1234567890 0 4 0 1 10 00\n' };
      if (args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40) + '\n', stderr: '' };
      if (args[0] === 'merge-base') return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'tag') return { status: 0, stdout: ['v0.1.0', 'v0.1.1', 'v0.0.9'].join(String.fromCharCode(10)), stderr: '' };
      throw new Error('Unexpected git command');
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.ancestryVerified, true);
  assert.equal(result.latestPreviousTag, 'v0.1.1');
  assert.ok(result.errors.some((error) => /strictly newer/.test(error)));
  assert.equal(calls.at(-1)[0], 'tag');
});
