import test from 'node:test';
import assert from 'node:assert/strict';
import { promoteContainerDigest } from '../scripts/promote-container-digest.js';

const image = 'ghcr.io/netcore-technologies/forge';
const digest = 'sha256:' + 'a'.repeat(64);
const otherDigest = 'sha256:' + 'b'.repeat(64);

function registryRunner({ existing = {} } = {}) {
  const tags = new Map(Object.entries(existing));
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    const operation = args[2];
    const reference = operation === 'inspect' ? args[3] : args[4];
    if (operation === 'inspect') {
      if (reference.includes('@')) {
        return { status: 0, stdout: 'Name: ' + reference + '\nDigest: ' + digest + '\n' };
      }
      if (!tags.has(reference)) {
        return { status: 1, stdout: '', stderr: 'ERROR: 404 Not Found: manifest unknown' };
      }
      return { status: 0, stdout: 'Name: ' + reference + '\nDigest: ' + tags.get(reference) + '\n' };
    }
    if (operation === 'create') {
      tags.set(reference, digest);
      return { status: 0, stdout: 'created\n', stderr: '' };
    }
    return { status: 1, stderr: 'unexpected Docker command' };
  };
  return { run, calls, tags };
}

test('promotes the immutable build digest to missing version and channel tags', () => {
  const fixture = registryRunner();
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
  assert.deepEqual(report.promoted.map((item) => item.status), ['created', 'created']);
  assert.equal(fixture.calls.length, 7);
  assert.deepEqual(fixture.calls[2].args, [
    'buildx', 'imagetools', 'create', '--tag', image + ':v0.2.0-beta.3', image + '@' + digest,
  ]);
  assert.deepEqual(fixture.calls[5].args, [
    'buildx', 'imagetools', 'create', '--tag', image + ':beta', image + '@' + digest,
  ]);
  for (const call of fixture.calls) {
    assert.equal(call.command, 'docker');
    assert.equal(call.options.shell, false);
    assert.equal(call.options.timeout, 60_000);
  }
});

test('promotes stable releases to the immutable version tag and latest alias', () => {
  const fixture = registryRunner();
  const report = promoteContainerDigest({
    image,
    digest,
    releaseTag: 'v1.4.2',
    channelTag: 'latest',
    run: fixture.run,
  });
  assert.deepEqual(report.promoted.map((item) => item.tag), ['v1.4.2', 'latest']);
  assert.deepEqual(report.promoted.map((item) => item.status), ['created', 'created']);
});

test('skips an existing immutable version tag when it already points at the exact build digest', () => {
  const releaseReference = image + ':v0.2.0-beta.3';
  const fixture = registryRunner({ existing: { [releaseReference]: digest } });
  const report = promoteContainerDigest({
    image,
    digest,
    releaseTag: 'v0.2.0-beta.3',
    channelTag: 'beta',
    run: fixture.run,
  });
  assert.deepEqual(report.promoted.map((item) => item.status), ['skipped-existing', 'created']);
  assert.equal(fixture.calls.some((call) => call.args[2] === 'create' && call.args[4] === releaseReference), false);
});

test('never overwrites an existing immutable version tag that points at a different digest', () => {
  const releaseReference = image + ':v0.2.0-beta.3';
  const fixture = registryRunner({ existing: { [releaseReference]: otherDigest } });
  assert.throws(() => promoteContainerDigest({
    image,
    digest,
    releaseTag: 'v0.2.0-beta.3',
    channelTag: 'beta',
    run: fixture.run,
  }), /already points to .* it was left unchanged/);
  assert.equal(fixture.calls.some((call) => call.args[2] === 'create'), false);
  assert.equal(fixture.tags.get(releaseReference), otherDigest);
});

test('skips an already-current channel alias and advances only a stale mutable alias', () => {
  const channelReference = image + ':beta';
  const alreadyCurrent = registryRunner({ existing: { [channelReference]: digest } });
  const skipped = promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: alreadyCurrent.run,
  });
  assert.deepEqual(skipped.promoted.map((item) => item.status), ['created', 'skipped-existing']);

  const stale = registryRunner({ existing: { [channelReference]: otherDigest } });
  const updated = promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: stale.run,
  });
  assert.deepEqual(updated.promoted.map((item) => item.status), ['created', 'updated-channel']);
  assert.equal(stale.tags.get(channelReference), digest);
});

test('accepts a concurrent exact channel promotion without a second conflicting write', () => {
  const releaseReference = image + ':v0.2.0-beta.3';
  const channelReference = image + ':beta';
  const fixture = registryRunner();
  let raced = false;
  const run = (command, args, options) => {
    const operation = args[2];
    const reference = operation === 'inspect' ? args[3] : args[4];
    if (operation === 'create' && reference === releaseReference && !raced) {
      raced = true;
      fixture.tags.set(reference, digest);
      return { status: 0, stdout: 'created\n', stderr: '' };
    }
    if (operation === 'create' && reference === channelReference) {
      fixture.tags.set(reference, digest);
      return { status: 1, stderr: '409 Conflict: tag was created by another retry' };
    }
    return fixture.run(command, args, options);
  };
  const report = promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run,
  });
  assert.deepEqual(report.promoted.map((item) => item.status), ['created', 'skipped-existing']);
});

test('rejects unsafe image names, digests, tags and mismatched release channels before running Docker', () => {
  const fixture = registryRunner();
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
      image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: fixture.run, ...patch,
    }));
  }
  assert.equal(fixture.calls.length, 0);
});

test('verifies the immutable source digest before attempting any tag mutation', () => {
  const fixture = registryRunner();
  const run = (command, args, options) => {
    fixture.calls.push({ command, args, options });
    if (args[2] === 'inspect' && args[3].includes('@')) {
      return { status: 0, stdout: 'Name: ' + args[3] + '\nDigest: ' + otherDigest + '\n' };
    }
    return fixture.run(command, args, options);
  };
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run,
  }), /source digest differs/);
  assert.equal(fixture.calls.length, 1);
});

test('fails closed when registry inspection, tag creation or target verification fails', () => {
  const authFailure = () => ({ status: 1, stderr: 'unauthorized: authentication required' });
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: authFailure,
  }), /Could not inspect the immutable build digest/);

  const sourceFailure = () => ({ status: 1, stderr: 'ERROR: 404 Not Found: manifest unknown' });
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: sourceFailure,
  }), /Could not inspect the immutable build digest/);

  const fixture = registryRunner();
  const createFailure = (command, args, options) => (
    args[2] === 'create' ? { status: 1, stderr: 'denied by registry' } : fixture.run(command, args, options)
  );
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: createFailure,
  }), /Could not promote immutable digest/);

  const malformed = (command, args) => args[2] === 'inspect'
    ? { status: 0, stdout: 'Name: image\nDigest: invalid\n' }
    : { status: 0, stdout: 'created\n' };
  assert.throws(() => promoteContainerDigest({
    image, digest, releaseTag: 'v0.2.0-beta.3', channelTag: 'beta', run: malformed,
  }), /exactly one SHA-256 digest/);
});
