import { spawnSync } from 'node:child_process';
import { constants, closeSync, fstatSync, lstatSync, openSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openNoFollowSync } from '../src/safe-fs.js';
import { fileURLToPath } from 'node:url';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const FINGERPRINT = /^(?:[A-F0-9]{40}|[A-F0-9]{64})$/;

export function inspectSignedTagEvidence({
  tagName,
  packageVersion,
  objectType,
  signatureValid,
  signerFingerprint,
  expectedFingerprint,
  baseRef,
  ancestryVerified,
}) {
  const errors = [];
  const version = typeof tagName === 'string' && tagName.startsWith('v') ? tagName.slice(1) : '';
  if (!SEMVER.test(version)) errors.push('Release tag must be v-prefixed semantic versioning.');
  if (typeof packageVersion !== 'string' || !SEMVER.test(packageVersion)) {
    errors.push('package.json must contain a valid semantic version.');
  } else if (version !== packageVersion) {
    errors.push('Release tag version does not match package.json.');
  }
  if (objectType !== 'tag') errors.push('Release tags must be annotated Git tag objects, not lightweight refs.');
  if (signatureValid !== true) errors.push('Git tag signature verification failed.');
  const actual = typeof signerFingerprint === 'string' ? signerFingerprint.replace(/\s+/g, '').toUpperCase() : '';
  const expected = typeof expectedFingerprint === 'string' ? expectedFingerprint.replace(/\s+/g, '').toUpperCase() : '';
  if (!FINGERPRINT.test(expected)) errors.push('A pinned 40- or 64-character release signing fingerprint is required.');
  if (!FINGERPRINT.test(actual)) errors.push('Git did not report a valid signing-key fingerprint.');
  else if (FINGERPRINT.test(expected) && actual !== expected) errors.push('Release tag was signed by an unexpected key fingerprint.');
  const hasBaseRef = baseRef !== undefined && baseRef !== null;
  if (hasBaseRef && (typeof baseRef !== 'string' || !baseRef.trim())) errors.push('A stable release base ref is required.');
  if (hasBaseRef && ancestryVerified !== true) {
    errors.push('Release tag target commit is not verified as an ancestor of the stable release base.');
  }
  return {
    ok: errors.length === 0,
    tag: tagName,
    version,
    annotated: objectType === 'tag',
    signed: signatureValid === true && FINGERPRINT.test(actual),
    signerFingerprint: FINGERPRINT.test(actual) ? actual : null,
    baseRef: hasBaseRef && typeof baseRef === 'string' && baseRef.trim() ? baseRef : null,
    ancestryVerified: hasBaseRef ? ancestryVerified === true : null,
    errors,
  };
}

function parseSemanticVersion(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^((?:0|[1-9]\d*))\.((?:0|[1-9]\d*))\.((?:0|[1-9]\d*))(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/);
  if (!match) return null;
  const prerelease = match[4] ? match[4].split('.') : [];
  if (prerelease.some((identifier) => /^\d+$/.test(identifier) && identifier.length > 1 && identifier.startsWith('0'))) {
    return null;
  }
  return {
    major: BigInt(match[1]),
    minor: BigInt(match[2]),
    patch: BigInt(match[3]),
    prerelease,
  };
}

export function compareSemanticVersions(left, right) {
  const a = parseSemanticVersion(left);
  const b = parseSemanticVersion(right);
  if (!a || !b) throw new TypeError('Both values must be valid semantic versions.');
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] < b[key]) return -1;
    if (a[key] > b[key]) return 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const count = Math.min(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < count; index += 1) {
    const av = a.prerelease[index];
    const bv = b.prerelease[index];
    const an = /^\d+$/.test(av);
    const bn = /^\d+$/.test(bv);
    if (an && bn) {
      const ai = BigInt(av);
      const bi = BigInt(bv);
      if (ai < bi) return -1;
      if (ai > bi) return 1;
    } else if (an !== bn) {
      return an ? -1 : 1;
    } else if (av !== bv) {
      return av < bv ? -1 : 1;
    }
  }
  if (a.prerelease.length === b.prerelease.length) return 0;
  return a.prerelease.length < b.prerelease.length ? -1 : 1;
}


const RELEASE_CHANNELS = new Map([
  ['alpha', 'alpha'], ['a', 'alpha'],
  ['beta', 'beta'], ['b', 'beta'],
  ['rc', 'rc'],
  ['canary', 'canary'],
  ['preview', 'preview'],
  ['nightly', 'nightly'], ['dev', 'nightly'],
]);

export function classifyReleaseChannel(tagName) {
  const version = typeof tagName === 'string' && tagName.startsWith('v') ? tagName.slice(1) : '';
  const parsed = parseSemanticVersion(version);
  if (!parsed) {
    return {
      ok: false,
      tagName,
      version,
      channel: null,
      npmDistTag: null,
      containerTag: null,
      githubPrerelease: null,
      errors: ['Release channel classification requires a valid v-prefixed semantic version.'],
    };
  }
  if (parsed.prerelease.length === 0) {
    return {
      ok: true,
      tagName,
      version,
      channel: 'stable',
      npmDistTag: 'latest',
      containerTag: 'latest',
      githubPrerelease: false,
      prereleaseIdentifiers: [],
      errors: [],
    };
  }
  const first = parsed.prerelease[0].toLowerCase();
  const channel = RELEASE_CHANNELS.get(first) || 'next';
  const npmDistTag = channel === 'preview' ? 'next' : channel;
  return {
    ok: true,
    tagName,
    version,
    channel,
    npmDistTag,
    containerTag: channel,
    githubPrerelease: true,
    prereleaseIdentifiers: parsed.prerelease,
    errors: [],
  };
}

export function inspectReleaseChannelPolicy({
  tagName,
  packageVersion,
  npmDistTag,
  containerTag,
  githubPrerelease,
} = {}) {
  const errors = [];
  const classification = classifyReleaseChannel(tagName);
  if (!classification.ok) return { ...classification, errors: [...classification.errors] };
  if (packageVersion !== classification.version) {
    errors.push('Release channel tag version does not match package.json.');
  }
  if (npmDistTag !== classification.npmDistTag) {
    errors.push('npm dist-tag must be "' + classification.npmDistTag + '" for the ' + classification.channel + ' channel.');
  }
  if (containerTag !== classification.containerTag) {
    errors.push('Container tag must be "' + classification.containerTag + '" for the ' + classification.channel + ' channel.');
  }
  if (githubPrerelease !== classification.githubPrerelease) {
    errors.push('GitHub prerelease flag must be ' + classification.githubPrerelease + ' for the ' + classification.channel + ' channel.');
  }
  return { ...classification, ok: errors.length === 0, errors };
}

export function writeGitHubReleaseOutputs(file, channel) {
  if (typeof file !== 'string' || !file.trim()) throw new TypeError('GitHub output file path is required.');
  if (!channel || channel.ok !== true
    || !/^[a-z][a-z0-9-]{0,31}$/.test(channel.channel || '')
    || !/^[a-z][a-z0-9-]{0,31}$/.test(channel.npmDistTag || '')
    || !/^[a-z][a-z0-9-]{0,31}$/.test(channel.containerTag || '')
    || typeof channel.githubPrerelease !== 'boolean') {
    throw new TypeError('A verified release-channel policy is required.');
  }
  const descriptor = openNoFollowSync(file, {
    label: 'GitHub release output file',
    flags: constants.O_WRONLY | constants.O_APPEND,
  });
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino) {
      throw new Error('GitHub output destination must be a regular non-symlink file.');
    }
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino) {
      throw new Error('GitHub output destination changed during validation.');
    }
    const lines = [
      'channel=' + channel.channel,
      'npm_tag=' + channel.npmDistTag,
      'container_tag=' + channel.containerTag,
      'github_prerelease=' + String(channel.githubPrerelease),
      '',
    ].join(String.fromCharCode(10));
    writeFileSync(descriptor, lines);
  } finally {
    closeSync(descriptor);
  }
  return true;
}

export function inspectVersionMonotonicity({ tagName, previousTags = [] } = {}) {
  const errors = [];
  const candidateVersion = typeof tagName === 'string' && tagName.startsWith('v') ? tagName.slice(1) : '';
  if (!SEMVER.test(candidateVersion) || !parseSemanticVersion(candidateVersion)) {
    errors.push('Release version must be a valid v-prefixed semantic version.');
    return { ok: false, candidateVersion, latestPreviousTag: null, errors };
  }
  if (!Array.isArray(previousTags) || previousTags.some((item) => typeof item !== 'string')) {
    errors.push('Previously merged release tags must be supplied as a string array.');
    return { ok: false, candidateVersion, latestPreviousTag: null, errors };
  }
  const validPrevious = previousTags
    .filter((item) => item !== tagName && /^v/.test(item))
    .filter((item) => SEMVER.test(item.slice(1)) && parseSemanticVersion(item.slice(1)));
  let latestPreviousTag = null;
  for (const previous of validPrevious) {
    if (!latestPreviousTag || compareSemanticVersions(previous.slice(1), latestPreviousTag.slice(1)) > 0) {
      latestPreviousTag = previous;
    }
  }
  if (latestPreviousTag && compareSemanticVersions(candidateVersion, latestPreviousTag.slice(1)) <= 0) {
    errors.push('Release version ' + candidateVersion + ' must be strictly newer than the latest version merged into main (' + latestPreviousTag + ').');
  }
  return {
    ok: errors.length === 0,
    candidateVersion,
    latestPreviousTag,
    errors,
  };
}

export function verifyReleaseTag({
  tagName,
  packageVersion,
  expectedFingerprint,
  baseRef = 'refs/remotes/origin/main',
  cwd = process.cwd(),
  run = spawnSync,
} = {}) {
  const expected = typeof expectedFingerprint === 'string'
    ? expectedFingerprint.replace(/\s+/g, '').toUpperCase()
    : '';
  const version = typeof tagName === 'string' && tagName.startsWith('v') ? tagName.slice(1) : '';
  const fail = ({ objectType = null, signatureValid = false, signerFingerprint = null } = {}) => inspectSignedTagEvidence({
    tagName,
    packageVersion,
    objectType,
    signatureValid,
    signerFingerprint,
    expectedFingerprint: expected,
    baseRef,
    ancestryVerified: false,
  });

  if (!SEMVER.test(version) || !SEMVER.test(packageVersion || '') || version !== packageVersion) return fail();
  if (!FINGERPRINT.test(expected)) return fail();
  if (typeof baseRef !== 'string' || !/^refs\/(?:heads|remotes\/origin)\/[A-Za-z0-9._/-]+$/.test(baseRef)
    || baseRef.includes('..') || baseRef.includes('//') || baseRef.endsWith('/') || baseRef.endsWith('.lock')) {
    return fail();
  }

  const options = {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 15000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    shell: false,
  };
  const object = run('git', ['cat-file', '-t', 'refs/tags/' + tagName], options);
  if (object.error || object.status !== 0) return fail();
  const objectType = (object.stdout || '').trim();
  if (objectType !== 'tag') return fail({ objectType });

  const verified = run('git', ['verify-tag', '--raw', tagName], options);
  const output = (verified.stdout || '') + '\n' + (verified.stderr || '');
  const fingerprint = output.match(/^\[GNUPG:\] VALIDSIG ([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})(?:\s|$)/m)?.[1];
  const signed = verified.status === 0 && !verified.error && Boolean(fingerprint);
  if (!signed) return fail({ objectType, signerFingerprint: fingerprint || null });

  const tagCommit = run('git', ['rev-parse', '--verify', 'refs/tags/' + tagName + '^{commit}'], options);
  const baseCommit = run('git', ['rev-parse', '--verify', baseRef + '^{commit}'], options);
  if (tagCommit.error || tagCommit.status !== 0 || baseCommit.error || baseCommit.status !== 0) {
    return fail({ objectType, signatureValid: true, signerFingerprint: fingerprint });
  }
  const tagSha = (tagCommit.stdout || '').trim();
  const baseSha = (baseCommit.stdout || '').trim();
  const validObjectId = /^[a-f0-9]{40,64}$/i;
  if (!validObjectId.test(tagSha) || !validObjectId.test(baseSha)) {
    return fail({ objectType, signatureValid: true, signerFingerprint: fingerprint });
  }
  const ancestry = run('git', ['merge-base', '--is-ancestor', tagSha, baseSha], options);
  const ancestryVerified = !ancestry.error && ancestry.status === 0;
  const evidence = {
    tagName,
    packageVersion,
    objectType,
    signatureValid: true,
    signerFingerprint: fingerprint,
    expectedFingerprint: expected,
    baseRef,
    ancestryVerified,
  };
  if (!ancestryVerified) return inspectSignedTagEvidence(evidence);
  const priorTags = run('git', ['tag', '--merged', baseRef, '--list', 'v*'], options);
  if (priorTags.error || priorTags.status !== 0) {
    const report = inspectSignedTagEvidence(evidence);
    return {
      ...report,
      ok: false,
      errors: [...report.errors, 'Unable to inspect previously merged release tags on the stable base.'],
    };
  }
  const monotonicity = inspectVersionMonotonicity({
    tagName,
    previousTags: (priorTags.stdout || '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
  });
  const report = inspectSignedTagEvidence(evidence);
  const rawChannel = classifyReleaseChannel(tagName);
  const channelPolicy = inspectReleaseChannelPolicy({
    tagName,
    packageVersion,
    npmDistTag: rawChannel.npmDistTag,
    containerTag: rawChannel.containerTag,
    githubPrerelease: rawChannel.githubPrerelease,
  });
  return {
    ...report,
    ...channelPolicy,
    ok: report.ok && monotonicity.ok && channelPolicy.ok,
    latestPreviousTag: monotonicity.latestPreviousTag,
    versionMonotonicityPassed: monotonicity.ok,
    errors: [...report.errors, ...monotonicity.errors, ...channelPolicy.errors],
  };
}
function run() {
  const tagName = process.argv[2] || '';
  if (typeof tagName !== 'string' || !tagName.startsWith('v') || !SEMVER.test(tagName.slice(1))) {
    throw new Error('Release tag must be a valid v-prefixed semantic version.');
  }
  const taggedManifest = spawnSync('git', ['show', 'refs/tags/' + tagName + ':package.json'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 15000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (taggedManifest.error || taggedManifest.status !== 0) {
    throw new Error('The signed release tag does not contain a readable package.json manifest.');
  }
  const manifest = JSON.parse(taggedManifest.stdout);
  const report = verifyReleaseTag({
    tagName,
    packageVersion: manifest.version,
    expectedFingerprint: process.env.FORGE_RELEASE_SIGNING_FINGERPRINT,
    baseRef: process.env.FORGE_RELEASE_BASE_REF || 'refs/remotes/origin/main',
  });
  if (!report.ok) {
    process.stderr.write(report.errors.join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`Verified annotated signed tag ${report.tag} with pinned signer ${report.signerFingerprint}.\n`);
  if (process.env.GITHUB_OUTPUT) writeGitHubReleaseOutputs(process.env.GITHUB_OUTPUT, report);
  process.stdout.write('Release channel: ' + report.channel + ' · npm dist-tag: ' + report.npmDistTag + ' · container tag: ' + report.containerTag + '.\n');
  process.stdout.write('No release or publication action was performed.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write(`Release tag verification failed: ${cause.message}\n`);
    process.exitCode = 1;
  }
}
