import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openNoFollowSync } from '../src/safe-fs.js';
import { spawnSync } from 'node:child_process';
import {
  classifyReleaseChannel,
  compareSemanticVersions,
  verifyReleaseTag,
} from './verify-release-tag.js';

const RECORD_TYPE = 'forge.release-rollback-manifest';
const MAX_MANIFEST_BYTES = 128 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const FINGERPRINT = /^(?:[A-F0-9]{40}|[A-F0-9]{64})$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PACKAGE = /^@[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const BASE_REF = /^refs\/(?:heads|remotes\/origin)\/[A-Za-z0-9._/-]+$/;
const IMAGE = 'ghcr.io/netcore-technologies/forge';
const OCI_MEDIA_TYPES = new Set([
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
]);
const SRI = /^sha512-[A-Za-z0-9+/]{80,90}={0,2}$/;

function canonicalize(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => (
      JSON.stringify(key) + ':' + canonicalize(value[key])
    )).join(',') + '}';
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function normalizedFingerprint(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : '';
}

function validTimestamp(value) {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(Date.parse(value)).toISOString() === value;
}

function validateBaseRef(value) {
  return typeof value === 'string' && BASE_REF.test(value)
    && !value.includes('..') && !value.includes('//')
    && !value.endsWith('/') && !value.endsWith('.lock');
}

function unsignedManifest(manifest) {
  const unsigned = { ...manifest };
  delete unsigned.recordId;
  delete unsigned.recordDigest;
  return unsigned;
}

function validIntegrity(value) {
  return typeof value === 'string' && SRI.test(value);
}

function validOciDigest(value) {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
}

function expectedRollbackInstructions({ packageName, channel, previousRelease }) {
  const previousVersion = previousRelease?.version || null;
  const previousOciDigest = previousRelease?.ociDigest || null;
  return {
    npm: {
      registry: 'https://registry.npmjs.org',
      packageName,
      distTag: channel.npmDistTag,
      restoreVersion: previousVersion,
      expectedIntegrity: previousRelease?.npmIntegrity || null,
      command: previousVersion
        ? 'npm dist-tag add ' + packageName + '@' + previousVersion + ' ' + channel.npmDistTag
        : null,
      executesAutomatically: false,
    },
    oci: {
      image: IMAGE,
      immutableTag: previousRelease?.ociTag || null,
      mutableAlias: channel.containerTag,
      restoreDigest: previousOciDigest,
      command: previousOciDigest
        ? 'docker buildx imagetools create --tag ' + IMAGE + ':' + channel.containerTag
          + ' ' + IMAGE + '@' + previousOciDigest
        : null,
      executesAutomatically: false,
    },
    githubRelease: {
      currentTag: channel.tagName,
      previousTag: previousRelease?.tag || null,
      action: 'Retain the current release and its assets as incident evidence; do not delete release history automatically.',
      executesAutomatically: false,
    },
  };
}

export function selectPreviousChannelRelease({ releaseTag, previousTags } = {}) {
  const current = classifyReleaseChannel(releaseTag);
  if (!current.ok) return { ok: false, previous: null, errors: [...current.errors] };
  if (!Array.isArray(previousTags) || previousTags.length > 10000) {
    return { ok: false, previous: null, errors: ['Previous release tags must be a bounded array.'] };
  }
  const errors = [];
  const candidates = [];
  for (const entry of previousTags) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.tag !== 'string' || !OBJECT_ID.test(entry.sourceCommit || '')) {
      errors.push('Previous release evidence must contain a tag and a full source commit ID.');
      continue;
    }
    const candidate = classifyReleaseChannel(entry.tag);
    if (!candidate.ok || candidate.channel !== current.channel || entry.tag === releaseTag) continue;
    if (compareSemanticVersions(candidate.version, current.version) >= 0) continue;
    candidates.push({
      ...entry,
      tag: entry.tag,
      version: candidate.version,
      sourceCommit: entry.sourceCommit.toLowerCase(),
    });
  }
  if (errors.length) return { ok: false, previous: null, errors };
  candidates.sort((left, right) => compareSemanticVersions(right.version, left.version));
  return { ok: true, previous: candidates[0] || null, errors: [] };
}

export function createReleaseRollbackManifest({
  repository,
  releaseTag,
  packageName,
  sourceCommit,
  baseRef = 'refs/remotes/origin/main',
  signingFingerprint,
  previousTags = [],
  preparedAt = new Date().toISOString(),
} = {}) {
  const errors = [];
  if (typeof repository !== 'string' || !REPOSITORY.test(repository)) {
    errors.push('Rollback manifest repository must be an owner/repository pair.');
  }
  if (typeof packageName !== 'string' || !PACKAGE.test(packageName)) {
    errors.push('Rollback manifest package name must be a valid scoped package name.');
  }
  if (typeof sourceCommit !== 'string' || !OBJECT_ID.test(sourceCommit)) {
    errors.push('Rollback manifest source commit must be a full Git object ID.');
  }
  if (!validateBaseRef(baseRef)) errors.push('Rollback manifest base ref must be a safe main branch ref.');
  if (!FINGERPRINT.test(normalizedFingerprint(signingFingerprint))) {
    errors.push('Rollback manifest requires the verified release signing fingerprint.');
  }
  if (!validTimestamp(preparedAt)) errors.push('Rollback manifest preparation time must be a canonical UTC timestamp.');
  const current = classifyReleaseChannel(releaseTag);
  if (!current.ok) errors.push(...current.errors);
  if (errors.length) throw new Error('Rollback manifest metadata is invalid: ' + errors.join(' '));

  const selection = selectPreviousChannelRelease({ releaseTag, previousTags });
  if (!selection.ok) throw new Error('Previous release history is invalid: ' + selection.errors.join(' '));
  const channel = {
    tagName: current.tagName,
    name: current.channel,
    npmDistTag: current.npmDistTag,
    containerTag: current.containerTag,
    githubPrerelease: current.githubPrerelease,
  };
  const previousRelease = selection.previous ? {
    ...selection.previous,
    sourceCommit: selection.previous.sourceCommit.toLowerCase(),
    signingFingerprint: normalizedFingerprint(selection.previous.signingFingerprint),
  } : null;
  if (previousRelease && (!FINGERPRINT.test(normalizedFingerprint(previousRelease.signingFingerprint))
    || !validIntegrity(previousRelease.npmIntegrity) || !validOciDigest(previousRelease.ociDigest)
    || previousRelease.ociTag !== previousRelease.tag || !OCI_MEDIA_TYPES.has(previousRelease.ociMediaType))) {
    throw new Error('Previous release rollback target must include a pinned signer, npm integrity and immutable OCI digest.');
  }
  const unsigned = {
    schemaVersion: 1,
    recordType: RECORD_TYPE,
    release: {
      repository,
      packageName,
      version: current.version,
      tag: releaseTag,
      sourceCommit: sourceCommit.toLowerCase(),
      baseRef,
      signingFingerprint: normalizedFingerprint(signingFingerprint),
      channel,
      preparedAt,
    },
    previousRelease,
    rollback: {
      state: previousRelease ? 'operator-confirmation-required' : 'no-prior-release-in-channel',
      automaticExecution: false,
      instructions: expectedRollbackInstructions({ packageName, channel, previousRelease }),
      confirmationsRequired: [
        'Confirm the incident scope and obtain explicit release-rollback approval.',
        'Verify the recorded npm integrity still matches the previous immutable package version.',
        'Verify the recorded OCI digest still resolves to the previous immutable image manifest.',
        'Verify this manifest digest and the current signed release tag before changing registry state.',
        'Run post-rollback install, smoke and provenance checks after any manually approved action.',
      ],
    },
  };
  const recordDigest = sha256(Buffer.from(canonicalize(unsigned), 'utf8'));
  return {
    ...unsigned,
    recordId: recordDigest.slice(0, 24),
    recordDigest,
  };
}

export function inspectReleaseRollbackManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return ['Release rollback manifest must be a JSON object.'];
  }
  if (manifest.schemaVersion !== 1 || manifest.recordType !== RECORD_TYPE) {
    errors.push('Release rollback manifest schema or record type is unsupported.');
  }

  const release = manifest.release;
  if (!release || typeof release !== 'object' || Array.isArray(release)) {
    errors.push('Release rollback manifest release metadata is missing.');
  } else {
    if (typeof release.repository !== 'string' || !REPOSITORY.test(release.repository)) {
      errors.push('Rollback manifest repository is invalid.');
    }
    if (typeof release.packageName !== 'string' || !PACKAGE.test(release.packageName)) {
      errors.push('Rollback manifest package name is invalid.');
    }
    if (typeof release.tag !== 'string' || !/^v/.test(release.tag)
      || !VERSION.test(release.tag.slice(1)) || release.version !== release.tag.slice(1)) {
      errors.push('Rollback manifest tag and package version do not match valid semantic versioning.');
    }
    if (typeof release.sourceCommit !== 'string' || !OBJECT_ID.test(release.sourceCommit)) {
      errors.push('Rollback manifest release source commit is invalid.');
    }
    if (!validateBaseRef(release.baseRef)) errors.push('Rollback manifest base ref is invalid.');
    if (typeof release.signingFingerprint !== 'string' || !FINGERPRINT.test(release.signingFingerprint)) {
      errors.push('Rollback manifest signer fingerprint is invalid.');
    }
    if (!validTimestamp(release.preparedAt)) errors.push('Rollback manifest preparation timestamp is invalid.');
    const classification = classifyReleaseChannel(release.tag);
    if (!classification.ok || !release.channel || typeof release.channel !== 'object'
      || release.channel.name !== classification.channel
      || release.channel.npmDistTag !== classification.npmDistTag
      || release.channel.containerTag !== classification.containerTag
      || release.channel.githubPrerelease !== classification.githubPrerelease
      || release.channel.tagName !== release.tag) {
      errors.push('Rollback manifest channel metadata does not match its signed release tag.');
    }
  }

  const previous = manifest.previousRelease;
  if (previous !== null) {
    if (!previous || typeof previous !== 'object' || Array.isArray(previous)
      || typeof previous.tag !== 'string' || !VERSION.test(previous.version || '')
      || previous.tag !== 'v' + previous.version || !OBJECT_ID.test(previous.sourceCommit || '')
      || !FINGERPRINT.test(previous.signingFingerprint || '')
      || !validIntegrity(previous.npmIntegrity)
      || !validOciDigest(previous.ociDigest) || previous.ociTag !== previous.tag
      || !OCI_MEDIA_TYPES.has(previous.ociMediaType)) {
      errors.push('Rollback manifest previous release metadata is malformed or lacks verified registry digests.');
    } else if (release && release.version && release.tag) {
      const currentChannel = classifyReleaseChannel(release.tag);
      const previousChannel = classifyReleaseChannel(previous.tag);
      if (!previousChannel.ok || !currentChannel.ok
        || previous.signingFingerprint !== release.signingFingerprint
        || previousChannel.channel !== currentChannel.channel
        || compareSemanticVersions(previous.version, release.version) >= 0) {
        errors.push('Rollback target must be older than the current release and in the same release channel.');
      }
    }
  }

  const rollback = manifest.rollback;
  const expectedState = previous ? 'operator-confirmation-required' : 'no-prior-release-in-channel';
  if (!rollback || typeof rollback !== 'object' || Array.isArray(rollback)
    || rollback.state !== expectedState || rollback.automaticExecution !== false
    || !Array.isArray(rollback.confirmationsRequired) || rollback.confirmationsRequired.length !== 5
    || rollback.confirmationsRequired.some((item) => typeof item !== 'string' || !item.trim())) {
    errors.push('Rollback instructions must remain manual and require all five operator confirmations.');
  } else if (release && release.channel) {
    const expected = expectedRollbackInstructions({
      packageName: release.packageName,
      channel: release.channel,
      previousRelease: previous,
    });
    if (canonicalize(rollback.instructions) !== canonicalize(expected)) {
      errors.push('Rollback instructions do not match the verified package, release channel and previous immutable registry digests.');
    }
  }

  if (typeof manifest.recordDigest !== 'string' || !DIGEST.test(manifest.recordDigest)
    || typeof manifest.recordId !== 'string' || manifest.recordId !== manifest.recordDigest.slice(0, 24)) {
    errors.push('Rollback manifest content digest or record ID is invalid.');
  } else {
    const expectedDigest = sha256(Buffer.from(canonicalize(unsignedManifest(manifest)), 'utf8'));
    if (expectedDigest !== manifest.recordDigest) errors.push('Rollback manifest content digest does not match its canonical contents.');
  }
  return errors;
}

export function writeReleaseRollbackManifest(filePath, manifest) {
  const errors = inspectReleaseRollbackManifest(manifest);
  if (errors.length) throw new Error('Refusing to write an invalid rollback manifest: ' + errors.join(' '));
  if (typeof filePath !== 'string' || !filePath.trim()) throw new TypeError('Rollback manifest output path is required.');
  const target = path.resolve(filePath);
  const parent = path.dirname(target);
  const parentStat = lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) {
    throw new Error('Rollback manifest destination must be inside an existing real directory.');
  }
  const name = path.basename(target);
  if (!SAFE_NAME.test(name)) throw new Error('Rollback manifest filename is unsafe.');
  let descriptor;
  let created = false;
  try {
    descriptor = openSync(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0),
      0o600,
    );
    created = true;
    writeFileSync(descriptor, JSON.stringify(manifest, null, 2) + '\n');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    return target;
  } catch (cause) {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { /* preserve the write failure */ }
    }
    if (created) {
      try { unlinkSync(target); } catch { /* preserve the original write failure */ }
    }
    throw cause;
  }
}

export function verifyReleaseRollbackManifest({ filePath, expectedRepository } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return { ok: false, errors: ['Rollback manifest file path is required.'], manifest: null };
  }
  let bytes;
  try {
    const target = path.resolve(filePath);
    const descriptor = openNoFollowSync(target, { label: 'Rollback manifest', flags: constants.O_RDONLY });
    try {
      const opened = fstatSync(descriptor);
      const current = lstatSync(target);
      if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
        || current.dev !== opened.dev || current.ino !== opened.ino
        || opened.size <= 0 || opened.size > MAX_MANIFEST_BYTES) {
        throw new Error('Rollback manifest must be a regular non-symlink JSON file under 128 KiB.');
      }
      bytes = readFileSync(descriptor);
      const after = fstatSync(descriptor);
      if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
        || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
        || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
        throw new Error('Rollback manifest changed during reading.');
      }
    } finally {
      closeSync(descriptor);
    }
  } catch (cause) {
    return { ok: false, errors: ['Cannot read rollback manifest: ' + cause.message], manifest: null };
  }
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, errors: ['Rollback manifest is not valid JSON.'], manifest: null };
  }
  const errors = inspectReleaseRollbackManifest(manifest);
  if (expectedRepository && manifest?.release?.repository !== expectedRepository) {
    errors.push('Rollback manifest belongs to a different repository.');
  }
  return { ok: errors.length === 0, errors, manifest };
}

function runProcess(command, args, options = {}) {
  const result = spawnSync(command, args, {
    ...options,
    stdio: 'pipe',
    timeout: options.timeout || 30_000,
    maxBuffer: options.maxBuffer || 8 * 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (result.error || result.status !== 0) {
    const message = result.error?.message || String(result.stderr || '').toString().trim();
    throw new Error(command + ' command failed: ' + (message || args[0] || 'unknown operation'));
  }
  return result;
}

function git(args) {
  return String(runProcess('git', args, { encoding: 'utf8' }).stdout || '').trim();
}

function verifyHistoricalTag(tag, expectedFingerprint, baseRef) {
  if (git(['cat-file', '-t', 'refs/tags/' + tag]) !== 'tag') {
    throw new Error('Previous release ' + tag + ' is not an annotated Git tag.');
  }
  const signature = runProcess('git', ['verify-tag', '--raw', tag], { encoding: 'utf8' });
  const output = String(signature.stdout || '') + '\n' + String(signature.stderr || '');
  const fingerprint = output.match(/^\[GNUPG:\] VALIDSIG ([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})(?:\s|$)/m)?.[1]?.toUpperCase();
  if (signature.status !== 0 || fingerprint !== expectedFingerprint) {
    throw new Error('Previous release ' + tag + ' is not signed by the pinned release key.');
  }
  const sourceCommit = git(['rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}']);
  if (!OBJECT_ID.test(sourceCommit)) throw new Error('Previous release ' + tag + ' has an invalid source commit.');
  const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', sourceCommit, baseRef], {
    stdio: 'pipe', timeout: 15_000, windowsHide: true, shell: false,
  });
  if (ancestry.error || ancestry.status !== 0) {
    throw new Error('Previous release ' + tag + ' is not an ancestor of ' + baseRef + '.');
  }
  const historicalManifest = JSON.parse(git(['show', 'refs/tags/' + tag + ':package.json']));
  const version = tag.slice(1);
  if (historicalManifest.name !== '@netcore-technologies/forge' || historicalManifest.version !== version) {
    throw new Error('Previous release ' + tag + ' does not match its historical package.json metadata.');
  }
  return { sourceCommit, signingFingerprint: fingerprint };
}

function npmIntegrity(packageName, version) {
  const result = runProcess('npm', ['view', packageName + '@' + version, 'dist.integrity', '--json'], {
    encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024,
  });
  let integrity;
  try { integrity = JSON.parse(String(result.stdout || '').trim()); }
  catch { integrity = String(result.stdout || '').trim().replace(/^["']|["']$/g, ''); }
  if (!validIntegrity(integrity)) {
    throw new Error('npm did not return a valid SHA-512 integrity value for ' + packageName + '@' + version + '.');
  }
  return integrity;
}

function ociDescriptor(image, tag) {
  const result = runProcess('docker', [
    'buildx', 'imagetools', 'inspect', image + ':' + tag,
    '--format', '{{json .Manifest}}',
  ], { encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
  let manifest;
  try { manifest = JSON.parse(String(result.stdout || '').trim()); }
  catch { throw new Error('OCI registry returned an invalid manifest descriptor for ' + image + ':' + tag + '.'); }
  if (manifest.schemaVersion !== 2 || !OCI_MEDIA_TYPES.has(manifest.mediaType)
    || !validOciDigest(manifest.digest)) {
    throw new Error('OCI registry returned an unsupported or incomplete manifest descriptor for ' + image + ':' + tag + '.');
  }
  return { digest: manifest.digest, mediaType: manifest.mediaType, ociTag: tag };
}

function readPreviousRegistryEvidence(packageName, tag) {
  const version = tag.slice(1);
  return {
    npmIntegrity: npmIntegrity(packageName, version),
    ...ociDescriptor(IMAGE, tag),
  };
}

export function verifyPreviousRegistryEvidence(previous, {
  packageName,
  run = spawnSync,
} = {}) {
  if (previous === null) return { ok: true, errors: [] };
  if (!previous || typeof previous !== 'object' || !validIntegrity(previous.npmIntegrity)
    || !validOciDigest(previous.ociDigest) || previous.ociTag !== previous.tag
    || !OCI_MEDIA_TYPES.has(previous.ociMediaType) || typeof run !== 'function'
    || typeof packageName !== 'string' || !PACKAGE.test(packageName)) {
    return { ok: false, errors: ['Previous registry evidence is incomplete.'] };
  }
  const errors = [];
  const npmResult = run('npm', ['view', packageName + '@' + previous.version, 'dist.integrity', '--json'], {
    encoding: 'utf8', stdio: 'pipe', timeout: 60_000, maxBuffer: 1024 * 1024, shell: false,
  });
  let liveIntegrity = '';
  try { liveIntegrity = JSON.parse(String(npmResult.stdout || '').trim()); }
  catch { liveIntegrity = String(npmResult.stdout || '').trim().replace(/^["']|["']$/g, ''); }
  if (npmResult.error || npmResult.status !== 0 || liveIntegrity !== previous.npmIntegrity) {
    errors.push('Previous npm package integrity is unavailable or no longer matches the rollback manifest.');
  }
  const ociResult = run('docker', [
    'buildx', 'imagetools', 'inspect', IMAGE + ':' + previous.ociTag,
    '--format', '{{json .Manifest}}',
  ], { encoding: 'utf8', stdio: 'pipe', timeout: 60_000, maxBuffer: 8 * 1024 * 1024, shell: false });
  if (ociResult.error || ociResult.status !== 0) {
    errors.push('Previous OCI image tag cannot be resolved from the registry.');
  } else {
    let descriptor;
    try {
      const manifest = JSON.parse(String(ociResult.stdout || '').trim());
      if (manifest.schemaVersion === 2 && OCI_MEDIA_TYPES.has(manifest.mediaType)
        && manifest.mediaType === previous.ociMediaType && validOciDigest(manifest.digest)) {
        descriptor = manifest.digest;
      }
    } catch { /* invalid manifest is rejected below */ }
    if (descriptor !== previous.ociDigest) {
      errors.push('Previous OCI immutable tag digest is unavailable or no longer matches the rollback manifest.');
    }
  }
  return { ok: errors.length === 0, errors };
}

function inferRepository() {
  const remote = git(['config', '--get', 'remote.origin.url']);
  const match = remote.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  return match ? match[1] : '';
}

function buildPreviousEvidence(releaseTag, packageName, expectedFingerprint, baseRef) {
  const current = classifyReleaseChannel(releaseTag);
  const tags = git(['tag', '--merged', baseRef, '--list', 'v*']).split(/\r?\n/).map((tag) => tag.trim()).filter(Boolean);
  const candidates = tags.filter((tag) => {
    if (tag === releaseTag) return false;
    const parsed = classifyReleaseChannel(tag);
    return parsed.ok && parsed.channel === current.channel
      && compareSemanticVersions(parsed.version, current.version) < 0;
  });
  const preliminary = candidates.map((tag) => ({
    tag,
    sourceCommit: git(['rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}']),
  }));
  const selection = selectPreviousChannelRelease({ releaseTag, previousTags: preliminary });
  if (!selection.ok) throw new Error(selection.errors.join(' '));
  if (!selection.previous) return null;
  const previous = selection.previous;
  const verified = verifyHistoricalTag(previous.tag, expectedFingerprint, baseRef);
  if (verified.sourceCommit !== previous.sourceCommit) {
    throw new Error('Previous release commit changed while building the rollback manifest.');
  }
  const historical = JSON.parse(git(['show', 'refs/tags/' + previous.tag + ':package.json']));
  if (historical.name !== packageName || historical.version !== previous.version) {
    throw new Error('Previous release package identity does not match the current package.');
  }
  const registry = readPreviousRegistryEvidence(packageName, previous.tag);
  return {
    tag: previous.tag,
    version: previous.version,
    sourceCommit: verified.sourceCommit,
    signingFingerprint: verified.signingFingerprint,
    npmIntegrity: registry.npmIntegrity,
    ociDigest: registry.digest,
    ociMediaType: registry.mediaType,
    ociTag: registry.ociTag,
  };
}

function run() {
  const [command, filePath = 'release-rollback-manifest.json'] = process.argv.slice(2);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const packageManifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const repository = process.env.GITHUB_REPOSITORY || inferRepository();

  if (command === 'verify') {
    const report = verifyReleaseRollbackManifest({
      filePath,
      expectedRepository: repository || undefined,
    });
    if (!report.ok) throw new Error(report.errors.join(' '));
    const registry = verifyPreviousRegistryEvidence(report.manifest.previousRelease, {
      packageName: report.manifest.release.packageName,
    });
    if (!registry.ok) throw new Error(registry.errors.join(' '));
    process.stdout.write('Release rollback manifest verified: ' + report.manifest.recordId
      + ' · ' + report.manifest.release.tag + ' · registry evidence matches · manual operator confirmation required. No rollback was executed.\n');
    return;
  }
  if (command !== 'create') {
    throw new Error('Usage: node scripts/release-rollback.js <create|verify> [MANIFEST_PATH]');
  }

  const releaseTag = process.env.FORGE_RELEASE_TAG || process.env.GITHUB_REF_NAME || '';
  const baseRef = process.env.FORGE_RELEASE_BASE_REF || 'refs/remotes/origin/main';
  const verifiedTag = verifyReleaseTag({
    tagName: releaseTag,
    packageVersion: packageManifest.version,
    expectedFingerprint: process.env.FORGE_RELEASE_SIGNING_FINGERPRINT,
    baseRef,
  });
  if (!verifiedTag.ok) {
    throw new Error('Rollback manifest requires a fully verified signed release tag: ' + verifiedTag.errors.join(' '));
  }
  const sourceCommit = git(['rev-parse', '--verify', 'refs/tags/' + releaseTag + '^{commit}']);
  const previous = buildPreviousEvidence(
    releaseTag,
    packageManifest.name,
    verifiedTag.signerFingerprint,
    baseRef,
  );
  const record = createReleaseRollbackManifest({
    repository,
    releaseTag,
    packageName: packageManifest.name,
    sourceCommit,
    baseRef,
    signingFingerprint: verifiedTag.signerFingerprint,
    previousTags: previous ? [previous] : [],
  });
  writeReleaseRollbackManifest(filePath, record);
  const verified = verifyReleaseRollbackManifest({ filePath, expectedRepository: repository });
  if (!verified.ok) throw new Error('Fresh rollback manifest failed verification: ' + verified.errors.join(' '));
  const registry = verifyPreviousRegistryEvidence(record.previousRelease, { packageName: packageManifest.name });
  if (!registry.ok) throw new Error('Fresh rollback registry evidence failed verification: ' + registry.errors.join(' '));
  process.stdout.write('Release rollback manifest verified: ' + record.recordId + ' · ' + releaseTag
    + ' · channel ' + record.release.channel.name + ' · previous target '
    + (record.previousRelease?.tag || 'none in this channel')
    + ' · manual operator confirmation required. No rollback was executed.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write('Release rollback manifest failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
