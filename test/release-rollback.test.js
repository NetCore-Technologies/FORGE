import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createReleaseRollbackManifest,
  inspectReleaseRollbackManifest,
  selectPreviousChannelRelease,
  verifyPreviousRegistryEvidence,
  verifyReleaseRollbackManifest,
  writeReleaseRollbackManifest,
} from '../scripts/release-rollback.js';

const fingerprint = 'A'.repeat(40);
const commit = (char) => char.repeat(40);
const sri = 'sha512-' + 'A'.repeat(86) + '==';
const ociDigest = 'sha256:' + 'b'.repeat(64);
const mediaType = 'application/vnd.oci.image.index.v1+json';

function evidence(tag, version, char) {
  return {
    tag,
    version,
    sourceCommit: commit(char),
    signingFingerprint: fingerprint,
    npmIntegrity: sri,
    ociDigest,
    ociMediaType: mediaType,
    ociTag: tag,
  };
}

const baseMetadata = (overrides = {}) => ({
  repository: 'NetCore-Technologies/FORGE',
  releaseTag: 'v1.2.3-beta.2',
  packageName: '@netcore-technologies/forge',
  sourceCommit: commit('c'),
  baseRef: 'refs/remotes/origin/main',
  signingFingerprint: fingerprint,
  preparedAt: '2026-11-28T12:00:00.000Z',
  previousTags: [
    evidence('v1.2.3-beta.1', '1.2.3-beta.1', 'b'),
    evidence('v1.2.2', '1.2.2', 'a'),
    evidence('v1.2.3-rc.1', '1.2.3-rc.1', 'd'),
    evidence('v1.2.3-beta.3', '1.2.3-beta.3', 'e'),
  ],
  ...overrides,
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-rollback-'));
  const manifestPath = path.join(root, 'release-rollback-manifest.json');
  return { root, manifestPath, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('rollback manifest selects the latest earlier release in the same channel only', () => {
  const selected = selectPreviousChannelRelease({
    releaseTag: 'v1.2.3-beta.2',
    previousTags: baseMetadata().previousTags,
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.previous.tag, 'v1.2.3-beta.1');
  assert.equal(selected.previous.sourceCommit, commit('b'));

  const stable = selectPreviousChannelRelease({
    releaseTag: 'v2.0.0',
    previousTags: [evidence('v1.9.9', '1.9.9', 'a'), evidence('v1.9.9-rc.5', '1.9.9-rc.5', 'b'), evidence('v1.9.8', '1.9.8', 'c')],
  });
  assert.equal(stable.previous.tag, 'v1.9.9');

  const none = selectPreviousChannelRelease({
    releaseTag: 'v0.1.0-canary.1',
    previousTags: [evidence('v0.1.0-beta.8', '0.1.0-beta.8', 'a')],
  });
  assert.equal(none.ok, true);
  assert.equal(none.previous, null);
});

test('rollback manifest creates content-addressed npm, OCI and GitHub recovery instructions', () => {
  const record = createReleaseRollbackManifest(baseMetadata());
  assert.deepEqual(inspectReleaseRollbackManifest(record), []);
  assert.equal(record.recordId, record.recordDigest.slice(0, 24));
  assert.equal(record.release.channel.name, 'beta');
  assert.equal(record.previousRelease.tag, 'v1.2.3-beta.1');
  assert.equal(record.rollback.state, 'operator-confirmation-required');
  assert.equal(record.rollback.automaticExecution, false);
  assert.equal(record.rollback.instructions.npm.restoreVersion, '1.2.3-beta.1');
  assert.equal(record.rollback.instructions.npm.distTag, 'beta');
  assert.equal(record.rollback.instructions.npm.expectedIntegrity, sri);
  assert.equal(record.rollback.instructions.npm.command,
    'npm dist-tag add @netcore-technologies/forge@1.2.3-beta.1 beta');
  assert.equal(record.rollback.instructions.oci.restoreDigest, ociDigest);
  assert.equal(record.rollback.instructions.oci.immutableTag, 'v1.2.3-beta.1');
  assert.equal(record.rollback.instructions.oci.executesAutomatically, false);
  assert.equal(record.rollback.instructions.githubRelease.previousTag, 'v1.2.3-beta.1');
});

test('rollback manifest records a safe no-prior-release state without inventing a target', () => {
  const record = createReleaseRollbackManifest(baseMetadata({
    releaseTag: 'v0.1.0-canary.1',
    previousTags: [evidence('v0.1.0-beta.1', '0.1.0-beta.1', 'b')],
  }));
  assert.deepEqual(inspectReleaseRollbackManifest(record), []);
  assert.equal(record.previousRelease, null);
  assert.equal(record.rollback.state, 'no-prior-release-in-channel');
  assert.equal(record.rollback.instructions.npm.command, null);
  assert.equal(record.rollback.instructions.oci.restoreDigest, null);
});

test('rollback manifest rejects malformed tags, commits, repository identity and timestamps', () => {
  assert.throws(() => createReleaseRollbackManifest(baseMetadata({ repository: 'not a repository' })),
    /owner\/repository pair/);
  assert.throws(() => createReleaseRollbackManifest(baseMetadata({ sourceCommit: 'abc' })),
    /full Git object ID/);
  assert.throws(() => createReleaseRollbackManifest(baseMetadata({ releaseTag: 'latest' })),
    /v-prefixed semantic version/);
  assert.throws(() => createReleaseRollbackManifest(baseMetadata({ preparedAt: 'tomorrow' })),
    /canonical UTC timestamp/);
  assert.throws(() => createReleaseRollbackManifest(baseMetadata({ signingFingerprint: 'untrusted' })),
    /signing fingerprint/);
});

test('rollback manifest refuses a matching previous release without verified registry evidence', () => {
  assert.throws(() => createReleaseRollbackManifest(baseMetadata({
    previousTags: [{ tag: 'v1.2.3-beta.1', sourceCommit: commit('b') }],
  })), /pinned signer, npm integrity and immutable OCI digest/);
});

test('rollback manifest detects edited release, channel, previous target and operator instructions', () => {
  const record = createReleaseRollbackManifest(baseMetadata());
  const alteredRelease = clone(record);
  alteredRelease.release.sourceCommit = commit('d');
  assert.ok(inspectReleaseRollbackManifest(alteredRelease).some((message) => message.includes('content digest')));

  const alteredChannel = clone(record);
  alteredChannel.release.channel.npmDistTag = 'latest';
  assert.ok(inspectReleaseRollbackManifest(alteredChannel).some((message) => message.includes('channel metadata')));

  const alteredPrevious = clone(record);
  alteredPrevious.previousRelease.tag = 'v1.2.3-rc.1';
  assert.ok(inspectReleaseRollbackManifest(alteredPrevious).some((message) => message.includes('content digest')));

  const automatic = clone(record);
  automatic.rollback.automaticExecution = true;
  assert.ok(inspectReleaseRollbackManifest(automatic).some((message) => message.includes('manual')));
});

test('rollback manifest writes exclusively and verifies repository and canonical digest', () => {
  const f = fixture();
  try {
    const record = createReleaseRollbackManifest(baseMetadata());
    assert.equal(writeReleaseRollbackManifest(f.manifestPath, record), f.manifestPath);
    const verified = verifyReleaseRollbackManifest({
      filePath: f.manifestPath,
      expectedRepository: 'NetCore-Technologies/FORGE',
    });
    assert.equal(verified.ok, true, verified.errors.join(' '));
    assert.throws(() => writeReleaseRollbackManifest(f.manifestPath, record), /EEXIST/);
    assert.equal(JSON.parse(readFileSync(f.manifestPath, 'utf8')).recordId, record.recordId);
  } finally {
    f.cleanup();
  }
});

test('rollback manifest verifier rejects symlinks and foreign repository manifests', () => {
  const f = fixture();
  try {
    const record = createReleaseRollbackManifest(baseMetadata());
    const outside = path.join(f.root, 'outside.json');
    writeFileSync(outside, JSON.stringify(record));
    const link = path.join(f.root, 'manifest-link.json');
    symlinkSync(outside, link);
    const linked = verifyReleaseRollbackManifest({ filePath: link });
    assert.equal(linked.ok, false);
    assert.match(linked.errors.join(' '), /non-symlink/);

    writeReleaseRollbackManifest(f.manifestPath, record);
    const foreign = verifyReleaseRollbackManifest({
      filePath: f.manifestPath,
      expectedRepository: 'another/repo',
    });
    assert.equal(foreign.ok, false);
    assert.match(foreign.errors.join(' '), /different repository/);
  } finally {
    f.cleanup();
  }
});

test('rollback manifest verifies live npm integrity and OCI digest without changing registry state', () => {
  const previous = evidence('v1.2.3-beta.1', '1.2.3-beta.1', 'b');
  const calls = [];
  const run = (command, args) => {
    calls.push({ command, args });
    if (command === 'npm') return { status: 0, stdout: JSON.stringify(sri), stderr: '' };
    return { status: 0, stdout: JSON.stringify({ schemaVersion: 2, mediaType, digest: ociDigest }), stderr: '' };
  };
  const valid = verifyPreviousRegistryEvidence(previous, {
    packageName: '@netcore-technologies/forge', run,
  });
  assert.equal(valid.ok, true, valid.errors.join(' '));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.command), ['npm', 'docker']);
  const changed = verifyPreviousRegistryEvidence({ ...previous, ociDigest: 'sha256:' + 'f'.repeat(64) }, {
    packageName: '@netcore-technologies/forge', run,
  });
  assert.equal(changed.ok, false);
  assert.ok(changed.errors.some((message) => message.includes('OCI immutable tag digest')));
});
