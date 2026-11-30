import {
  constants, closeSync, fstatSync, fsyncSync, lstatSync, openSync,
  readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { inspectArtifactBundle } from './verify-release-artifacts.js';

const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MAX_SBOM_BYTES = 50 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_SIGNATURE_BYTES = 1024 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const MAX_DESTINATIONS = 8;

function maximumBytesFor(name) {
  if (name.endsWith('.tgz')) return MAX_ARCHIVE_BYTES;
  if (name.endsWith('.spdx.json')) return MAX_SBOM_BYTES;
  if (name.endsWith('.asc')) return MAX_SIGNATURE_BYTES;
  if (name === 'SHA256SUMS') return MAX_MANIFEST_BYTES;
  throw new Error('Unsupported release artifact filename: ' + name);
}

function pathContains(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function readRegularFile(directory, name) {
  if (!SAFE_NAME.test(name)) throw new Error('Unsafe artifact filename: ' + name);
  const file = path.join(directory, name);
  const before = lstatSync(file);
  const maximum = maximumBytesFor(name);
  if (before.isSymbolicLink() || !before.isFile() || before.size <= 0 || before.size > maximum) {
    throw new Error('Mirror artifact must be a regular non-symlink file within its size limit: ' + name);
  }
  const descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.size !== before.size || after.size > maximum) {
      throw new Error('Mirror artifact changed or exceeded its size limit: ' + name);
    }
    return readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function writeExclusive(directory, name, bytes) {
  const target = path.join(directory, name);
  let descriptor;
  try {
    descriptor = openSync(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0),
      0o600,
    );
    writeFileSync(descriptor, bytes);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    return true;
  } catch (cause) {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { /* preserve the write failure */ }
    }
    if (cause.code === 'EEXIST') {
      const existing = readRegularFile(directory, name);
      if (existing.equals(bytes)) return false;
      throw new Error('Refusing to overwrite a different mirrored artifact: ' + target);
    }
    try { unlinkSync(target); } catch { /* file may not have been created */ }
    throw cause;
  }
}

function removeCreatedFile(directory, name, expectedBytes) {
  const target = path.join(directory, name);
  try {
    const current = readRegularFile(directory, name);
    if (current.equals(expectedBytes)) unlinkSync(target);
  } catch {
    // Never remove a file that has been replaced or cannot be verified.
  }
}

function normalizeDirectory(directory, label) {
  if (typeof directory !== 'string' || !directory.trim()) throw new TypeError(label + ' must be a non-empty path.');
  const resolved = path.resolve(directory);
  const metadata = lstatSync(resolved);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error(label + ' must be an existing real directory, not a symlink: ' + resolved);
  }
  return realpathSync(resolved);
}

export function mirrorArtifactBundle({
  sourceDirectory,
  destinations,
  expectedName,
  expectedVersion,
  expectedFingerprint,
  requireSignatures = false,
} = {}) {
  if (!Array.isArray(destinations) || destinations.length < 1 || destinations.length > MAX_DESTINATIONS) {
    throw new RangeError('Provide between 1 and ' + MAX_DESTINATIONS + ' mirror destinations.');
  }
  if (typeof requireSignatures !== 'boolean') throw new TypeError('requireSignatures must be a boolean.');

  const source = normalizeDirectory(sourceDirectory, 'Source artifact directory');
  const destinationPaths = destinations.map((directory, index) => normalizeDirectory(directory, 'Mirror destination ' + (index + 1)));
  const allPaths = [source, ...destinationPaths];
  for (let index = 0; index < allPaths.length; index += 1) {
    for (let other = index + 1; other < allPaths.length; other += 1) {
      if (pathContains(allPaths[index], allPaths[other]) || pathContains(allPaths[other], allPaths[index])) {
        throw new Error('Source and mirror directories must be separate, non-overlapping locations.');
      }
    }
  }
  if (new Set(destinationPaths).size !== destinationPaths.length) {
    throw new Error('Mirror destinations must be unique after path resolution.');
  }

  const verificationOptions = {
    expectedName,
    expectedVersion,
    expectedFingerprint,
    requireSignatures,
  };
  const sourceReport = inspectArtifactBundle(source, verificationOptions);
  if (!sourceReport.ok) {
    throw new Error('Refusing to mirror an invalid release artifact bundle: ' + sourceReport.errors.join(' '));
  }

  const names = [...sourceReport.files].sort();
  const artifacts = new Map(names.map((name) => [name, readRegularFile(source, name)]));
  const digests = Object.fromEntries([...artifacts].map(([name, bytes]) => [
    name,
    createHash('sha256').update(bytes).digest('hex'),
  ]));

  // Inspect every destination before writing to any of them. This prevents a
  // conflict in a later mirror from leaving earlier mirrors partially updated.
  for (let index = 0; index < destinationPaths.length; index += 1) {
    const destination = destinationPaths[index];
    const allowed = new Set(names);
    const present = readdirSync(destination);
    const unexpected = present.filter((name) => !allowed.has(name));
    if (unexpected.length) {
      throw new Error('Mirror destination contains unrelated files: ' + unexpected.join(', ') + '.');
    }
    for (const name of present) {
      const existing = readRegularFile(destination, name);
      if (!existing.equals(artifacts.get(name))) {
        throw new Error('Mirror destination contains a different version of ' + name + ': ' + destination);
      }
    }
  }

  const created = [];
  try {
    const results = [];
    for (const destination of destinationPaths) {
      const copied = [];
      const alreadyPresent = [];
      for (const [name, bytes] of artifacts) {
        if (writeExclusive(destination, name, bytes)) {
          created.push({ directory: destination, name, bytes });
          copied.push(name);
        } else {
          alreadyPresent.push(name);
        }
      }
      const report = inspectArtifactBundle(destination, verificationOptions);
      if (!report.ok) {
        throw new Error('Mirrored artifact verification failed at ' + destination + ': ' + report.errors.join(' '));
      }
      for (const [name, expectedBytes] of artifacts) {
        const actualBytes = readRegularFile(destination, name);
        if (!actualBytes.equals(expectedBytes)) {
          throw new Error('Mirrored artifact bytes changed after verification: ' + destination + '/' + name);
        }
      }
      results.push({
        directory: destination,
        copied,
        alreadyPresent,
        files: names.length,
        signed: report.signed,
      });
    }
    return {
      ok: true,
      source,
      files: names,
      digests,
      destinations: results,
      signed: sourceReport.signed,
    };
  } catch (cause) {
    for (const item of created.reverse()) removeCreatedFile(item.directory, item.name, item.bytes);
    throw cause;
  }
}

function run() {
  const [sourceDirectory, ...destinations] = process.argv.slice(2);
  if (!sourceDirectory || destinations.length === 0) {
    throw new Error('Usage: npm run mirror:artifacts -- DIST_DIRECTORY MIRROR_DIRECTORY [MIRROR_DIRECTORY ...]');
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const result = mirrorArtifactBundle({
    sourceDirectory: path.resolve(sourceDirectory),
    destinations: destinations.map((directory) => path.resolve(directory)),
    expectedName: manifest.name,
    expectedVersion: manifest.version,
    expectedFingerprint: process.env.FORGE_RELEASE_SIGNING_FINGERPRINT,
    requireSignatures: process.env.FORGE_REQUIRE_ARTIFACT_SIGNATURES === 'true',
  });
  process.stdout.write('Mirrored ' + result.files.length + ' verified release artifacts to '
    + result.destinations.length + ' destination(s). ' + (result.signed ? 'All detached signatures verified.' : 'Unsigned candidate bundle preserved.') + '\n');
  for (const destination of result.destinations) {
    process.stdout.write('  ' + destination.directory + ': '
      + destination.copied.length + ' copied, ' + destination.alreadyPresent.length + ' already present.\n');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (cause) {
    process.stderr.write('Artifact mirroring failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
