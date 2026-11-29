import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyContainerSignature } from '../src/container-signature.js';

const image = 'ghcr.io/netcore-technologies/forge';
const digest = 'sha256:' + 'a'.repeat(64);
const reference = image + '@' + digest;
const identity = 'https://github.com/NetCore-Technologies/FORGE/.github/workflows/container-publish.yml@refs/heads/latest/development';
const releaseIdentity = 'https://github.com/NetCore-Technologies/FORGE/.github/workflows/container-publish.yml@refs/tags/v0.2.0-beta.3';

function verifiedPayload(targetDigest = digest) {
  return [{
    critical: {
      identity: { 'docker-reference': image },
      image: { 'docker-manifest-digest': targetDigest },
      type: 'cosign container image signature',
    },
    optional: {},
  }];
}

test('verifies an immutable FORGE image digest against the exact development workflow identity', () => {
  let call;
  const report = verifyContainerSignature({
    reference,
    identity,
    run: (...args) => {
      call = args;
      return { status: 0, stdout: JSON.stringify(verifiedPayload()), stderr: '' };
    },
  });
  assert.equal(report.ok, true);
  assert.equal(report.digest, digest);
  assert.equal(report.signatureCount, 1);
  assert.equal(call[0], 'cosign');
  assert.deepEqual(call[1], [
    'verify',
    '--certificate-identity', identity,
    '--certificate-oidc-issuer', 'https://token.actions.githubusercontent.com',
    reference,
  ]);
  assert.equal(call[2].shell, false);
  assert.equal(call[2].timeout, 60_000);
});

test('accepts a valid signed release-tag workflow identity', () => {
  const report = verifyContainerSignature({
    reference,
    identity: releaseIdentity,
    run: () => ({ status: 0, stdout: JSON.stringify(verifiedPayload()) }),
  });
  assert.equal(report.ok, true);
  assert.equal(report.identity, releaseIdentity);
});

test('rejects mutable tags, other images and malformed digests before invoking Cosign', () => {
  let calls = 0;
  const run = () => { calls += 1; return { status: 0, stdout: '[]' }; };
  const invalidReferences = [
    image + ':latest',
    image + '@sha256:' + 'A'.repeat(64),
    image + '@sha256:1234',
    'ghcr.io/other/forge@' + digest,
    'ghcr.io/netcore-technologies/other@' + digest,
    image + '@' + digest + ':latest',
  ];
  for (const invalid of invalidReferences) {
    assert.throws(() => verifyContainerSignature({ reference: invalid, identity, run }), /Image reference/);
  }
  assert.equal(calls, 0);
});

test('rejects untrusted workflow identities and arbitrary branches before invoking Cosign', () => {
  let calls = 0;
  const run = () => { calls += 1; return { status: 0, stdout: '[]' }; };
  const invalidIdentities = [
    'https://github.com/attacker/FORGE/.github/workflows/container-publish.yml@refs/heads/main',
    'https://github.com/NetCore-Technologies/FORGE/.github/workflows/other.yml@refs/heads/latest/development',
    identity.replace('latest/development', 'feature/new'),
    identity + ' --insecure-ignore-tlog',
    'https://github.com/NetCore-Technologies/FORGE/.github/workflows/container-publish.yml@refs/tags/not-a-version',
  ];
  for (const invalid of invalidIdentities) {
    assert.throws(() => verifyContainerSignature({ reference, identity: invalid, run }), /Identity must be/);
  }
  assert.equal(calls, 0);
});

test('fails closed for Cosign errors, absent signatures, malformed JSON and digest mismatches', () => {
  const failedCommand = verifyContainerSignature({ reference, identity, run: () => ({ status: 1, stderr: 'no matching signatures' }) });
  assert.equal(failedCommand.ok, false);
  assert.match(failedCommand.error, /no matching signatures/);

  const missing = verifyContainerSignature({ reference, identity, run: () => ({ status: 0, stdout: '[]' }) });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no verified signature/);

  const malformed = verifyContainerSignature({ reference, identity, run: () => ({ status: 0, stdout: 'not-json' }) });
  assert.equal(malformed.ok, false);
  assert.match(malformed.error, /malformed verification output/);

  const mismatch = verifyContainerSignature({ reference, identity, run: () => ({ status: 0, stdout: JSON.stringify(verifiedPayload('sha256:' + 'b'.repeat(64))) }) });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.error, /exact digest/);
});

test('fails closed when Cosign returns a payload for another repository', () => {
  const payload = verifiedPayload();
  payload[0].critical.identity['docker-reference'] = 'ghcr.io/attacker/forge';
  const report = verifyContainerSignature({ reference, identity, run: () => ({ status: 0, stdout: JSON.stringify(payload) }) });
  assert.equal(report.ok, false);
  assert.match(report.error, /exact digest/);
});

test('validates that the injected command runner is callable', () => {
  assert.throws(() => verifyContainerSignature({ reference, identity, run: null }), /runner must be a function/);
});
