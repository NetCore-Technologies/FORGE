import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MAX_SBOM_BYTES = 50 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_SIGNATURE_BYTES = 1024 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const HASH_LINE = /^([a-f0-9]{64})  ([A-Za-z0-9][A-Za-z0-9._-]{0,180})$/;
const FINGERPRINT = /^(?:[A-F0-9]{40}|[A-F0-9]{64})$/i;

function normalizeFingerprint(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : '';
}

function readBoundedRegularFile(directory, name, maximumBytes) {
  if (!SAFE_NAME.test(name) || name === '.' || name === '..') throw new Error('Unsafe artifact filename: ' + name);
  const file = path.join(directory, name);
  const noFollow = constants.O_NOFOLLOW || 0;
  const descriptor = openSync(file, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK || 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size > maximumBytes) {
      throw new Error('Artifact must be a regular non-symlink file within the size limit: ' + name);
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size
      || after.size > maximumBytes) {
      throw new Error('Artifact changed or exceeded the size limit: ' + name);
    }
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

function extractVerifiedFingerprint(output) {
  const line = String(output || '').split(/\r?\n/).find((item) => item.startsWith('[GNUPG:] VALIDSIG '));
  if (!line) return null;
  const fields = line.trim().split(/\s+/);
  const signingFingerprint = fields[2] || '';
  const primaryFingerprint = fields[11] || '';
  const selected = FINGERPRINT.test(primaryFingerprint) ? primaryFingerprint : signingFingerprint;
  return FINGERPRINT.test(selected) ? selected.toUpperCase() : null;
}

export function verifyDetachedSignature({
  directory,
  signatureName,
  fileName,
  expectedFingerprint,
  run = spawnSync,
}) {
  const expected = normalizeFingerprint(expectedFingerprint);
  if (!FINGERPRINT.test(expected)) {
    return { ok: false, signerFingerprint: null, error: 'A pinned 40- or 64-character signing fingerprint is required.' };
  }
  if (!SAFE_NAME.test(signatureName || '') || !SAFE_NAME.test(fileName || '')) {
    return { ok: false, signerFingerprint: null, error: 'Signature verification requires safe relative artifact filenames.' };
  }
  try {
    readBoundedRegularFile(directory, signatureName, MAX_SIGNATURE_BYTES);
    readBoundedRegularFile(directory, fileName, MAX_ARCHIVE_BYTES);
  } catch (cause) {
    return { ok: false, signerFingerprint: null, error: cause.message };
  }
  const result = run('gpg', ['--batch', '--status-fd=1', '--verify', signatureName, fileName], {
    cwd: directory,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  const output = (result.stdout || '') + '\n' + (result.stderr || '');
  const signerFingerprint = extractVerifiedFingerprint(output);
  if (result.error || result.status !== 0 || !signerFingerprint) {
    return { ok: false, signerFingerprint, error: 'GPG could not verify the detached signature for ' + fileName + '.' };
  }
  if (signerFingerprint !== expected) {
    return {
      ok: false,
      signerFingerprint,
      error: 'Detached signature for ' + fileName + ' was created by an unexpected signing key.',
    };
  }
  return { ok: true, signerFingerprint, error: null };
}

export function inspectArtifactBundle(directory, {
  expectedName,
  expectedVersion,
  expectedFingerprint,
  requireSignatures = false,
  run = spawnSync,
} = {}) {
  const errors = [];
  if (typeof requireSignatures !== 'boolean') {
    return { ok: false, errors: ['requireSignatures must be a boolean.'], files: [] };
  }
  let entries;
  try {
    const directoryStat = lstatSync(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
      return { ok: false, errors: ['Artifact directory must be a real directory, not a symlink.'], files: [] };
    }
    entries = readdirSync(directory);
  } catch (cause) {
    return { ok: false, errors: ['Cannot read artifact directory: ' + cause.message], files: [] };
  }

  const archives = entries.filter((name) => name.endsWith('.tgz'));
  const sboms = entries.filter((name) => name.endsWith('.spdx.json'));
  const manifests = entries.filter((name) => name === 'SHA256SUMS');
  if (archives.length !== 1) errors.push('Artifact bundle must contain exactly one .tgz package archive.');
  if (sboms.length !== 1) errors.push('Artifact bundle must contain exactly one .spdx.json SBOM.');
  if (manifests.length !== 1) errors.push('Artifact bundle must contain exactly one SHA256SUMS manifest.');

  const signatureNames = archives.length === 1 && sboms.length === 1 && manifests.length === 1
    ? [archives[0] + '.asc', sboms[0] + '.asc', 'SHA256SUMS.asc']
    : [];
  const presentSignatures = signatureNames.filter((name) => entries.includes(name));
  const arbitrarySignatures = entries.filter((name) => name.endsWith('.asc') && !signatureNames.includes(name));
  if (arbitrarySignatures.length) {
    errors.push('Artifact bundle contains an unexpected signature file: ' + arbitrarySignatures.join(', ') + '.');
  }
  if (presentSignatures.length > 0 && presentSignatures.length !== signatureNames.length) {
    errors.push('Artifact bundle must contain all three detached .asc signatures or none.');
  }
  if (requireSignatures && presentSignatures.length !== signatureNames.length) {
    errors.push('Release artifact bundle is missing one or more required detached .asc signatures.');
  }
  const expected = new Set([...archives, ...sboms, ...manifests, ...(presentSignatures.length === signatureNames.length ? signatureNames : [])]);
  for (const name of entries) {
    if (!SAFE_NAME.test(name) || name === '.' || name === '..') errors.push('Artifact bundle contains an unsafe filename: ' + name);
    else if (!expected.has(name)) errors.push('Artifact bundle contains an unexpected file: ' + name);
  }
  if (errors.length) return { ok: false, errors, files: entries };

  const archiveName = archives[0];
  const sbomName = sboms[0];
  const archiveBytes = safeRead(directory, archiveName, MAX_ARCHIVE_BYTES, errors);
  const sbomBytes = safeRead(directory, sbomName, MAX_SBOM_BYTES, errors);
  const manifestBytes = safeRead(directory, 'SHA256SUMS', MAX_MANIFEST_BYTES, errors);
  if (!archiveBytes || !sbomBytes || !manifestBytes) return { ok: false, errors, files: entries };

  let sbom;
  try {
    sbom = JSON.parse(sbomBytes.toString('utf8'));
    if (!sbom || typeof sbom !== 'object' || !/^SPDX-2\./.test(sbom.spdxVersion || '')) {
      errors.push('SBOM must be a valid SPDX 2.x JSON document.');
    }
    if (!Array.isArray(sbom.packages) || sbom.packages.length === 0) errors.push('SPDX SBOM must describe at least one package.');
    if (typeof sbom.name !== 'string' || !sbom.name.trim()) errors.push('SPDX SBOM must include a document name.');
    if (expectedName !== undefined || expectedVersion !== undefined) {
      if (typeof expectedName !== 'string' || !expectedName.trim()
        || typeof expectedVersion !== 'string' || !expectedVersion.trim()) {
        errors.push('Expected package name and version must both be supplied to verify SBOM identity.');
      } else if (!sbom.packages.some((item) => item.name === expectedName && item.versionInfo === expectedVersion)) {
        errors.push('SPDX SBOM does not describe the expected package ' + expectedName + '@' + expectedVersion + '.');
      }
    }
  } catch (cause) {
    errors.push('SPDX SBOM is not valid JSON: ' + cause.message);
  }

  try {
    const lines = manifestBytes.toString('utf8').trim().split(/\r?\n/);
    if (lines.length !== 2) throw new Error('expected exactly two checksum records');
    const records = new Map();
    for (const line of lines) {
      const match = line.match(HASH_LINE);
      if (!match) throw new Error('checksum record has an invalid format');
      if (records.has(match[2])) throw new Error('checksum manifest contains a duplicate filename');
      records.set(match[2], match[1]);
    }
    const actualNames = new Set([archiveName, sbomName]);
    if (records.size !== actualNames.size || [...records.keys()].some((name) => !actualNames.has(name))) {
      throw new Error('checksum manifest must cover exactly the package archive and SBOM');
    }
    for (const [name, bytes] of [[archiveName, archiveBytes], [sbomName, sbomBytes]]) {
      const actual = createHash('sha256').update(bytes).digest('hex');
      if (records.get(name) !== actual) errors.push('SHA-256 checksum mismatch: ' + name);
    }
  } catch (cause) {
    errors.push('SHA256SUMS is invalid: ' + cause.message);
  }

  const signerFingerprints = [];
  if (presentSignatures.length === signatureNames.length) {
    const expected = normalizeFingerprint(expectedFingerprint);
    if (!FINGERPRINT.test(expected)) {
      errors.push('A pinned 40- or 64-character fingerprint is required to trust detached artifact signatures.');
    } else {
      const signedFiles = [archiveName, sbomName, 'SHA256SUMS'];
      for (let index = 0; index < signedFiles.length; index += 1) {
        const verified = verifyDetachedSignature({
          directory,
          signatureName: signatureNames[index],
          fileName: signedFiles[index],
          expectedFingerprint: expected,
          run,
        });
        if (!verified.ok) errors.push(verified.error);
        else signerFingerprints.push(verified.signerFingerprint);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    files: entries,
    archive: archiveName,
    sbom: sbomName,
    archiveBytes: archiveBytes.length,
    sbomBytes: sbomBytes.length,
    signed: presentSignatures.length === signatureNames.length,
    signerFingerprints,
  };
}

function safeRead(directory, name, maximumBytes, errors) {
  try { return readBoundedRegularFile(directory, name, maximumBytes); }
  catch (cause) {
    errors.push(cause.message);
    return null;
  }
}

function run() {
  const directory = path.resolve(process.argv[2] || 'dist');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let manifest;
  try { manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')); }
  catch (cause) {
    process.stderr.write('Cannot read package manifest for SBOM identity checks: ' + cause.message + String.fromCharCode(10));
    process.exitCode = 1;
    return;
  }
  const report = inspectArtifactBundle(directory, {
    expectedName: manifest.name,
    expectedVersion: manifest.version,
    expectedFingerprint: process.env.FORGE_RELEASE_SIGNING_FINGERPRINT,
    requireSignatures: process.env.FORGE_REQUIRE_ARTIFACT_SIGNATURES === 'true',
  });
  if (!report.ok) {
    process.stderr.write(report.errors.join('\n') + '\n');
    process.exitCode = 1;
  } else {
    const signatureMessage = report.signed ? ' (three detached signatures verified)' : ' (unsigned candidate; no signatures required)';
    process.stdout.write('Release artifact bundle verified: ' + report.archive + ', ' + report.sbom + ', SHA256SUMS' + signatureMessage + '.\n');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
