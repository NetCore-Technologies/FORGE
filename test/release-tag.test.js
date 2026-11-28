import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyReleaseChannel, compareSemanticVersions, inspectReleaseChannelPolicy, inspectSignedTagEvidence, inspectVersionMonotonicity, verifyReleaseTag, writeGitHubReleaseOutputs } from '../scripts/verify-release-tag.js';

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
  assert.equal(result.channel, 'stable');
  assert.equal(result.npmDistTag, 'latest');
  assert.equal(result.githubPrerelease, false);
  assert.deepEqual(calls.map((call) => call.args[0]), ['cat-file', 'verify-tag', 'rev-parse', 'rev-parse', 'merge-base', 'tag']);
  assert.deepEqual(calls.at(-2).args, ['merge-base', '--is-ancestor', 'a'.repeat(40), 'b'.repeat(40)]);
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

test('release channel classification routes stable and prerelease tags independently', () => {
  const cases = [
    ['v1.2.3', 'stable', 'latest', 'latest', false],
    ['v1.2.3-alpha.1', 'alpha', 'alpha', 'alpha', true],
    ['v1.2.3-a.2', 'alpha', 'alpha', 'alpha', true],
    ['v1.2.3-beta.1', 'beta', 'beta', 'beta', true],
    ['v1.2.3-b.4', 'beta', 'beta', 'beta', true],
    ['v1.2.3-rc.2', 'rc', 'rc', 'rc', true],
    ['v1.2.3-canary.1', 'canary', 'canary', 'canary', true],
    ['v1.2.3-preview.1', 'preview', 'next', 'preview', true],
    ['v1.2.3-nightly.20261128', 'nightly', 'nightly', 'nightly', true],
    ['v1.2.3-snapshot.5', 'next', 'next', 'next', true],
  ];
  for (const [tagName, channel, npmDistTag, containerTag, githubPrerelease] of cases) {
    const result = classifyReleaseChannel(tagName);
    assert.equal(result.ok, true, tagName);
    assert.deepEqual(
      [result.channel, result.npmDistTag, result.containerTag, result.githubPrerelease],
      [channel, npmDistTag, containerTag, githubPrerelease],
    );
    const policy = inspectReleaseChannelPolicy({
      tagName, packageVersion: result.version, npmDistTag, containerTag, githubPrerelease,
    });
    assert.equal(policy.ok, true, tagName);
  }
  assert.equal(classifyReleaseChannel('v1.2.3-rc.01').ok, false);
  assert.equal(classifyReleaseChannel('latest').ok, false);
});

test('release channel policy rejects cross-channel publication configuration', () => {
  const stable = inspectReleaseChannelPolicy({
    tagName: 'v1.2.3',
    packageVersion: '1.2.3',
    npmDistTag: 'next',
    containerTag: 'latest',
    githubPrerelease: true,
  });
  assert.equal(stable.ok, false);
  assert.equal(stable.errors.length, 2);
  const prerelease = inspectReleaseChannelPolicy({
    tagName: 'v1.2.3-rc.1',
    packageVersion: '1.2.3',
    npmDistTag: 'latest',
    containerTag: 'rc',
    githubPrerelease: true,
  });
  assert.equal(prerelease.ok, false);
  assert.ok(prerelease.errors.some((error) => /tag version does not match/.test(error)));
  assert.ok(prerelease.errors.some((error) => /npm dist-tag must be/.test(error)));
});

test('release channel outputs append only validated values to a regular workflow file', async () => {
  const { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-channel-output-'));
  try {
    const output = path.join(root, 'output');
    writeFileSync(output, 'existing=true\n');
    const policy = inspectReleaseChannelPolicy({
      tagName: 'v1.2.3-rc.1',
      packageVersion: '1.2.3-rc.1',
      npmDistTag: 'rc',
      containerTag: 'rc',
      githubPrerelease: true,
    });
    assert.equal(writeGitHubReleaseOutputs(output, policy), true);
    assert.match(readFileSync(output, 'utf8'), /npm_tag=rc/);
    assert.match(readFileSync(output, 'utf8'), /github_prerelease=true/);
    const link = path.join(root, 'link');
    symlinkSync(output, link);
    assert.throws(() => writeGitHubReleaseOutputs(link, policy), /non-symlink/);
    assert.throws(() => writeGitHubReleaseOutputs(output, { ok: true, channel: 'bad\nvalue' }), /verified release-channel policy/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
