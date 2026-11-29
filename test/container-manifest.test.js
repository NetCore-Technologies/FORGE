import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REQUIRED_PLATFORMS, parseContainerManifest, verifyContainerManifest } from '../src/container-manifest.js';

const image = 'ghcr.io/netcore-technologies/forge';
const digest = 'sha256:' + 'a'.repeat(64);
const reference = image + '@' + digest;

function descriptor(os, architecture, suffix, variant) {
  return {
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    digest: 'sha256:' + suffix.repeat(64),
    size: 1234,
    platform: { os, architecture, ...(variant ? { variant } : {}) },
  };
}

function index(manifests = [
  descriptor('linux', 'amd64', 'b'),
  descriptor('linux', 'arm64', 'c', 'v8'),
  {
    mediaType: 'application/vnd.oci.image.manifest.v1+json',
    digest: 'sha256:' + 'd'.repeat(64),
    size: 800,
    platform: { os: 'unknown', architecture: 'unknown' },
    annotations: { 'vnd.docker.reference.type': 'attestation-manifest' },
  },
]) {
  return {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests,
  };
}

test('verifies amd64 and arm64 from an immutable OCI index and ignores Buildx attestations as platforms', () => {
  let call;
  const report = verifyContainerManifest({
    reference,
    run: (...args) => {
      call = args;
      return { status: 0, stdout: JSON.stringify(index()) };
    },
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.requiredPlatforms, DEFAULT_REQUIRED_PLATFORMS);
  assert.deepEqual(report.verifiedPlatforms, ['linux/amd64', 'linux/arm64/v8']);
  assert.equal(report.attestationManifests, 1);
  assert.equal(report.descriptorCount, 3);
  assert.equal(call[0], 'docker');
  assert.deepEqual(call[1], ['buildx', 'imagetools', 'inspect', '--raw', reference]);
  assert.equal(call[2].shell, false);
  assert.equal(call[2].timeout, 60_000);
});

test('accepts Docker manifest-list media type as well as OCI image indexes', () => {
  const manifest = index();
  manifest.mediaType = 'application/vnd.docker.distribution.manifest.list.v2+json';
  const report = parseContainerManifest({ reference, rawManifest: JSON.stringify(manifest) });
  assert.equal(report.ok, true);
});

test('rejects an index missing one of the required architectures', () => {
  const report = parseContainerManifest({
    reference,
    rawManifest: JSON.stringify(index([descriptor('linux', 'amd64', 'b')])),
  });
  assert.equal(report.ok, false);
  assert.match(report.error, /linux\/arm64/);
});

test('honours an explicitly requested architecture variant', () => {
  const manifest = index([
    descriptor('linux', 'amd64', 'b'),
    descriptor('linux', 'arm64', 'c', 'v8'),
  ]);
  const correct = parseContainerManifest({
    reference,
    rawManifest: manifest,
    requiredPlatforms: ['linux/amd64', 'linux/arm64/v8'],
  });
  assert.equal(correct.ok, true);
  const wrongVariant = parseContainerManifest({
    reference,
    rawManifest: manifest,
    requiredPlatforms: ['linux/amd64', 'linux/arm64/v9'],
  });
  assert.equal(wrongVariant.ok, false);
  assert.match(wrongVariant.error, /linux\/arm64\/v9/);
});

test('rejects duplicate platform descriptors and malformed descriptor digests', () => {
  const duplicate = index([descriptor('linux', 'amd64', 'b'), descriptor('linux', 'amd64', 'c'), descriptor('linux', 'arm64', 'd')]);
  assert.match(parseContainerManifest({ reference, rawManifest: JSON.stringify(duplicate) }).error, /duplicate platform/);
  const invalidDigest = index();
  invalidDigest.manifests[0].digest = 'sha256:bad';
  assert.match(parseContainerManifest({ reference, rawManifest: JSON.stringify(invalidDigest) }).error, /malformed manifest descriptor/);
});

test('rejects unknown platform descriptors unless they are marked as Buildx attestations', () => {
  const unknown = index([
    descriptor('linux', 'amd64', 'b'),
    descriptor('linux', 'arm64', 'c'),
    { ...descriptor('unknown', 'unknown', 'd'), annotations: {} },
  ]);
  assert.match(parseContainerManifest({ reference, rawManifest: JSON.stringify(unknown) }).error, /malformed platform/);
});

test('rejects malformed JSON, unsupported media types and incomplete index roots', () => {
  assert.match(parseContainerManifest({ reference, rawManifest: '{' }).error, /malformed JSON/);
  const badType = index();
  badType.mediaType = 'application/json';
  assert.match(parseContainerManifest({ reference, rawManifest: JSON.stringify(badType) }).error, /supported OCI/);
  const noDescriptors = index([]);
  assert.match(parseContainerManifest({ reference, rawManifest: JSON.stringify(noDescriptors) }).error, /between 1 and 64/);
});

test('fails closed when Docker Buildx cannot inspect the registry manifest', () => {
  const report = verifyContainerManifest({
    reference,
    run: () => ({ status: 1, stderr: 'manifest unknown' }),
  });
  assert.equal(report.ok, false);
  assert.match(report.error, /manifest unknown/);
});

test('rejects mutable references and invalid or duplicate requested platform lists', () => {
  assert.throws(() => verifyContainerManifest({ reference: image + ':latest' }), /immutable digest/);
  assert.throws(() => verifyContainerManifest({ reference, requiredPlatforms: [] }), /between 1 and 32/);
  assert.throws(() => verifyContainerManifest({ reference, requiredPlatforms: ['linux/amd64','linux/amd64'] }), /duplicate OS\/architecture/);
  assert.throws(() => verifyContainerManifest({ reference, requiredPlatforms: ['linux'] }), /os\/architecture/);
});
