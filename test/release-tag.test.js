import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectSignedTagEvidence, verifyReleaseTag } from '../scripts/verify-release-tag.js';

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

test('tag verification executes git without a shell and pins the validated signer', () => {
  const calls = [];
  const result = verifyReleaseTag({
    tagName: 'v0.1.0',
    packageVersion: '0.1.0',
    expectedFingerprint: fingerprint,
    cwd: '/repo',
    run: (command, args, options) => {
      calls.push({ command, args, options });
      if (args[0] === 'cat-file') return { status: 0, stdout: 'tag\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '[GNUPG:] VALIDSIG ' + fingerprint + ' 1234567890 0 4 0 1 10 00\n' };
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map((call) => call.args[0]), ['cat-file', 'verify-tag']);
  assert.ok(calls.every((call) => call.command === 'git' && call.options.shell === false));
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
