import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostReleaseSmokePlan } from '../src/release-smoke.js';

const manifest = {
  name: '@netcore-technologies/forge',
  version: '1.2.3',
  bin: { forge: './bin/forge.js' },
  engines: { node: '>=22.14.0' },
};

const artifacts = [
  'forge-1.2.3.tgz',
  'forge.spdx.json',
  'SHA256SUMS',
  'forge-1.2.3.tgz.asc',
  'forge.spdx.json.asc',
  'SHA256SUMS.asc',
];

test('post-release smoke plan covers artifact trust registry install CLI GUI and immutable container checks', () => {
  const plan = createPostReleaseSmokePlan({
    manifest,
    repository: 'NetCore-Technologies/FORGE',
    tag: 'v1.2.3',
    artifactNames: artifacts,
  });
  assert.equal(plan.mode, 'plan-only');
  assert.equal(plan.executed, false);
  assert.equal(plan.publishPerformed, false);
  assert.equal(plan.requiredSteps, 9);
  assert.ok(plan.steps.some((item) => item.id === 'artifact-provenance'));
  assert.ok(plan.steps.some((item) => item.id === 'isolated-install'));
  assert.ok(plan.steps.some((item) => item.id === 'control-center'));
  assert.ok(plan.steps.every((item) => Array.isArray(item.args) && typeof item.command === 'string'));
});

test('smoke plan includes APT active-key verification only when distribution is enabled', () => {
  const enabled = createPostReleaseSmokePlan({
    manifest, repository: 'NetCore-Technologies/FORGE', tag: 'v1.2.3',
    artifactNames: artifacts, aptEnabled: true,
  });
  assert.equal(enabled.aptEnabled, true);
  assert.equal(enabled.steps.find((item) => item.id === 'apt-metadata').required, true);
  const disabled = createPostReleaseSmokePlan({
    manifest, repository: 'NetCore-Technologies/FORGE', tag: 'v1.2.3',
    artifactNames: artifacts, aptEnabled: false,
  });
  assert.equal(disabled.steps.find((item) => item.id === 'apt-metadata').required, false);
});

test('smoke plan rejects a mismatched release tag and malformed repository identity', () => {
  assert.throws(() => createPostReleaseSmokePlan({
    manifest, repository: 'NetCore-Technologies/FORGE', tag: 'v9.9.9', artifactNames: artifacts,
  }), /must match package.json version/);
  assert.throws(() => createPostReleaseSmokePlan({
    manifest, repository: 'https://github.com/NetCore-Technologies/FORGE', tag: 'v1.2.3', artifactNames: artifacts,
  }), /owner\/repository/);
});

test('smoke plan fails closed when the downloaded bundle is incomplete or unsafe', () => {
  assert.throws(() => createPostReleaseSmokePlan({
    manifest, repository: 'NetCore-Technologies/FORGE', tag: 'v1.2.3',
    artifactNames: ['forge-1.2.3.tgz', '../SHA256SUMS'],
  }), /safe relative filenames/);
  assert.throws(() => createPostReleaseSmokePlan({
    manifest, repository: 'NetCore-Technologies/FORGE', tag: 'v1.2.3',
    artifactNames: ['forge-1.2.3.tgz', 'SHA256SUMS'],
  }), /one SPDX SBOM/);
});

test('smoke plan rejects manifest metadata that cannot produce an executable package', () => {
  assert.throws(() => createPostReleaseSmokePlan({
    manifest: { ...manifest, bin: {} },
    repository: 'NetCore-Technologies/FORGE', tag: 'v1.2.3', artifactNames: artifacts,
  }), /release manifest and CLI entry point/);
});
