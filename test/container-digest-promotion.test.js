import test from 'node:test';
import assert from 'node:assert/strict';
import { promoteContainerDigest } from '../scripts/promote-container-digest.js';

const image = 'ghcr.io/netcore-technologies/forge';
const digest = 'sha256:' + 'a'.repeat(64);

function successfulRunner({ targetDigest = digest } = {}) {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    if (args[2] === 'inspect') {
      return { status: 0, stdout: 'Name: ' + args[3] + '\nDigest: ' + (args[3].includes('@') ? digest : targetDigest) + '\n' };
    }
    return { status: 0, stdout: 'created\n', stderr: '' };
  };
  return { run, calls };
}

test('promotes the immutable build digest to the version and verified channel tags', () => {
  const fixture = successfulRunner();
  const report = promoteContainerDigest({
    image,
    digest,
    releaseTag: 'v0.2.0-beta.3',
    channelTag: 'beta',
    run: fixture.run,
  });
  assert.equal(report.ok, true);
  assert.equal(report.source, image + '@' + digest);
  assert.deepEqual(report.promoted.map((item) => item.tag), ['v0.2.0-beta.3', 'beta']);
  assert.equal(fixture.calls.length, 5);
  assert.deepEqual(fixture.calls[1].args, [
    'buildx', 'imagetools', 'create', '--tag', image + ':v0.2.0-beta.3', image + '@' + digest,
  ]);
  assert.deepEqual(fixture.calls[3].args, [
    'buildx', 'imagetools', 'create', '--tag', image + ':beta', image + '@' + digest,
  ]);
  for (const call of fixture.calls) {
    assert.equal(call.command, 'docker');
    assert.equal(call.options.shell, false);
    assert.equal(call.options.timeout, 60_000);
  }
});

test('promotes stable releases to the immutable version tag and latest alias', () => {
  const fixture = successfulRunner();
  const report = promoteContainerDigest({
    image,
    digest,
    releaseTag: 'v1.4.2',
    channelTag: 'latest',
    run: fixture.run,
  });
  assert.deepEqual(report.promoted.map((item) => item.tag), ['v1.4.2', 'latest']);
});

test('rejects unsafe image names, digests, tags and mismatched release channels before running Docker', () => {
  const fixture = successfulRunner();
  const invalid = [
    { image: 'ghcr.io/netcore-technologies/forge:latest' },
    { image: 'ghcr.io/netcore-technologies/../forge' },
    { digest: 'sha256:' + 'A'.repeat(64) },
    { digest: 'sha256:1234' },
    { releaseTag: '../latest' },
    { channelTag: 'latest' },
    { releaseTag: 'v0.2.0-beta.3', channelTag: 'rc' },
    { releaseTag: 'not-a-version', channelTag: 'beta' },
    { channelTag: 'beta:latest' },
  ];
  for (const patch of invalid) {
    assert.throws(() => promoteContainerDigest({
      image,
      digest,
      releaseTag: 'v0.2.0-beta.3',
      channelTag: 'beta',
      run: fixture.run,
      ...patch,
    }));
  }
  assert.equal(fixture.calls.length, 0);
});

test('verifies the immutable source digest before attempting any tag mutation', () => {
  const fixture = successfulRunner({ targetDigest: 'sha256:' + 'b'.repeat(64) });
  const run = (command, args, options) => {
    fixture.calls.push({ command, args, options });
    return { status: 0, stdout: 'Name: ' + args[3] + '\nDigest: sha256:' + 'b'.repeat(64) + '\n' };
  };
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run,
  }), /source digest differs/);
  assert.equal(fixture.calls.length, 1);
});

test('fails closed when source inspection, tag creation or target verification fails', () => {
  const sourceFailure = () => ({ status: 1, stderr: 'unauthorized' });
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: sourceFailure,
  }), /Could not inspect/);

  let count = 0;
  const createFailure = () => {
    count += 1;
    return count === 1
      ? { status: 0, stdout: 'Digest: ' + digest + '\n' }
      : { status: 1, stderr: 'denied' };
  };
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: createFailure,
  }), /Could not promote/);

  const mismatch = successfulRunner({ targetDigest: 'sha256:' + 'b'.repeat(64) });
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: mismatch.run,
  }), /not the requested immutable digest/);
});

test('rejects malformed or ambiguous registry digest inspection output', () => {
  const run = () => ({ status: 0, stdout: 'Name: image\nDigest: invalid\n' });
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run,
  }), /exactly one SHA-256 digest/);
});
