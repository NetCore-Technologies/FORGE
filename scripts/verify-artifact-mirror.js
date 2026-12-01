import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openNoFollowSync } from '../src/safe-fs.js';
import { inspectArtifactBundle } from './verify-release-artifacts.js';

const MAX_MANIFEST_BYTES = 1024 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const DIGEST = /^[a-f0-9]{64}$/;

function readManifest(file) {
  const descriptor = openNoFollowSync(file, { label: 'Mirror file', flags: constants.O_RDONLY });
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size <= 0 || opened.size > MAX_MANIFEST_BYTES) {
      throw new Error('Mirror manifest must be a regular non-symlink file under 1 MiB.');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size
      || after.size > MAX_MANIFEST_BYTES) {
      throw new Error('Mirror manifest changed or exceeded its size limit.');
    }
    return bytes.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
}

function readArtifact(directory, name, maxBytes) {
  if (!SAFE_NAME.test(name)) throw new Error('Mirror manifest contains an unsafe file name.');
  const file = path.join(directory, name);
  const descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size <= 0 || opened.size > maxBytes) {
      throw new Error('Mirrored artifact is not a regular file within its size limit: ' + name);
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size || after.size > maxBytes) {
      throw new Error('Mirrored artifact changed or exceeded its size limit: ' + name);
    }
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

export function verifyArtifactMirror({
  directory,
  manifestFile = directory + '.forge-mirror.json',
  expectedName,
  expectedVersion,
  expectedFingerprint,
  requireSignatures = false,
} = {}) {
  const errors = [];
  if (typeof directory !== 'string' || !directory.trim()) {
    return { ok: false, errors: ['Mirror directory is required.'], verified: [] };
  }
  const resolvedDirectory = path.resolve(directory);
  const expectedManifest = resolvedDirectory + '.forge-mirror.json';
  if (typeof manifestFile !== 'string' || path.resolve(manifestFile) !== expectedManifest) {
    return { ok: false, errors: ['Mirror manifest must be the deterministic sidecar beside its directory.'], verified: [] };
  }

  let manifest;
  try {
    manifest = JSON.parse(readManifest(expectedManifest));
  } catch (cause) {
    return { ok: false, errors: ['Cannot read mirror manifest: ' + cause.message], verified: [] };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.schemaVersion !== 1) {
    return { ok: false, errors: ['Mirror manifest schema version is invalid.'], verified: [] };
  }
  if (!manifest.package || manifest.package.name !== expectedName || manifest.package.version !== expectedVersion) {
    errors.push('Mirror manifest package identity does not match the expected package and version.');
  }
  if (typeof manifest.signed !== 'boolean' || !Array.isArray(manifest.signerFingerprints) || !Array.isArray(manifest.files)) {
    errors.push('Mirror manifest signed status, signer list or file list is malformed.');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0 || manifest.files.length > 8) {
    errors.push('Mirror manifest must list between 1 and 8 verified bundle files.');
  }
  if (errors.length) return { ok: false, errors, verified: [] };

  const names = new Set();
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.name !== 'string' || !SAFE_NAME.test(entry.name)
      || !Number.isSafeInteger(entry.size) || entry.size <= 0
      || typeof entry.sha256 !== 'string' || !DIGEST.test(entry.sha256)) {
      errors.push('Mirror manifest contains a malformed artifact entry.');
      continue;
    }
    if (names.has(entry.name)) errors.push('Mirror manifest contains duplicate artifact entries.');
    names.add(entry.name);
  }
  if (errors.length) return { ok: false, errors, verified: [] };

  const bundle = inspectArtifactBundle(resolvedDirectory, {
    expectedName,
    expectedVersion,
    expectedFingerprint,
    requireSignatures,
  });
  if (!bundle.ok) return { ok: false, errors: bundle.errors, verified: [] };
  const actualNames = [...bundle.files].sort();
  const listedNames = [...names].sort();
  if (actualNames.length !== listedNames.length || actualNames.some((name, index) => name !== listedNames[index])) {
    errors.push('Mirror manifest file list does not match the release bundle contents.');
  }
  const verified = [];
  for (const entry of manifest.files) {
    let maximum;
    if (entry.name.endsWith('.tgz')) maximum = 250 * 1024 * 1024;
    else if (entry.name.endsWith('.spdx.json')) maximum = 50 * 1024 * 1024;
    else if (entry.name.endsWith('.asc')) maximum = 1024 * 1024;
    else if (entry.name === 'SHA256SUMS') maximum = 64 * 1024;
    else {
      errors.push('Mirror manifest lists an unsupported artifact: ' + entry.name);
      continue;
    }
    try {
      const bytes = readArtifact(resolvedDirectory, entry.name, maximum);
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (bytes.length !== entry.size || digest !== entry.sha256) {
        errors.push('Mirror manifest digest or size mismatch: ' + entry.name);
        continue;
      }
      verified.push({ name: entry.name, size: entry.size, sha256: digest });
    } catch (cause) {
      errors.push(cause.message);
    }
  }
  if (manifest.signed !== bundle.signed) errors.push('Mirror manifest signature status does not match the artifact bundle.');
  const manifestFingerprints = [...manifest.signerFingerprints].sort();
  const actualFingerprints = [...bundle.signerFingerprints].sort();
  if (manifestFingerprints.length !== actualFingerprints.length
    || manifestFingerprints.some((fingerprint, index) => fingerprint !== actualFingerprints[index])) {
    errors.push('Mirror manifest signer fingerprints do not match verified detached signatures.');
  }
  return { ok: errors.length === 0, errors, manifest: expectedManifest, verified };
}

function run() {
  const [directory] = process.argv.slice(2);
  if (!directory) throw new Error('Usage: npm run verify:mirror -- MIRROR_DIRECTORY');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const packageInfo = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const report = verifyArtifactMirror({
    directory: path.resolve(directory),
    expectedName: packageInfo.name,
    expectedVersion: packageInfo.version,
    expectedFingerprint: process.env.FORGE_RELEASE_SIGNING_FINGERPRINT,
    requireSignatures: process.env.FORGE_REQUIRE_ARTIFACT_SIGNATURES === 'true',
  });
  if (!report.ok) {
    process.stderr.write(report.errors.join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write('Artifact mirror verified: ' + report.verified.length + ' files, sidecar ' + report.manifest + '.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write('Artifact mirror verification failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
