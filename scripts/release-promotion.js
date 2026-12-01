import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openNoFollowSync } from '../src/safe-fs.js';
import { openNoFollowSync } from '../src/safe-fs.js';
import { spawnSync } from 'node:child_process';
import { inspectArtifactBundle } from './verify-release-artifacts.js';

const RECORD_TYPE = 'forge.release-candidate-promotion';
const MAX_RECORD_BYTES = 128 * 1024;
const MAX_ARTIFACT_BYTES = 250 * 1024 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SOURCE_REF = /^refs\/(?:heads|tags)\/[A-Za-z0-9._/-]+$/;
const WORKFLOW_PATH = /^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/;
const ARTIFACT_ROLES = Object.freeze({
  package: (name) => name.endsWith('.tgz'),
  sbom: (name) => name.endsWith('.spdx.json'),
  'checksum-manifest': (name) => name === 'SHA256SUMS',
});

function canonicalize(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => (
      JSON.stringify(key) + ':' + canonicalize(value[key])
    )).join(',') + '}';
  }
  return JSON.stringify(value);
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readRegularFile(directory, name, maximumBytes) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name) || name === '.' || name === '..') {
    throw new Error('Unsafe release candidate artifact filename.');
  }
  const file = path.join(directory, name);
  const descriptor = openNoFollowSync(file, { label: 'Release promotion file', flags: constants.O_RDONLY });
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size <= 0 || opened.size > maximumBytes) {
      throw new Error('Release candidate artifact must be a regular non-symlink file within its size limit: ' + name);
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size || after.size > maximumBytes) {
      throw new Error('Release candidate artifact changed during inspection: ' + name);
    }
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

function validateMetadata({
  repository,
  sourceRef,
  sourceCommit,
  workflowPath,
  runId,
  runAttempt,
  runUrl,
  preparedAt,
  packageName,
  packageVersion,
}) {
  const errors = [];
  if (typeof repository !== 'string' || !REPOSITORY.test(repository)) {
    errors.push('Candidate repository must be an owner/repository pair.');
  }
  if (typeof sourceRef !== 'string' || !SOURCE_REF.test(sourceRef) || sourceRef.includes('..')) {
    errors.push('Candidate source ref must be a safe fully qualified Git branch or tag ref.');
  }
  if (typeof sourceCommit !== 'string' || !COMMIT.test(sourceCommit)) {
    errors.push('Candidate source commit must be a full 40- or 64-character Git object ID.');
  }
  if (typeof workflowPath !== 'string' || !WORKFLOW_PATH.test(workflowPath)) {
    errors.push('Candidate workflow path must identify a workflow file under .github/workflows/.');
  }
  if (typeof packageName !== 'string' || !/^[A-Za-z0-9@._/-]{1,214}$/.test(packageName)) {
    errors.push('Candidate package name is invalid.');
  }
  if (typeof packageVersion !== 'string' || !VERSION.test(packageVersion)) {
    errors.push('Candidate package version must be valid semantic versioning.');
  }
  if (runId !== null && runId !== undefined
    && (typeof runId !== 'string' || !/^\d{1,20}$/.test(runId))) {
    errors.push('Candidate workflow run ID must be a positive numeric string or null.');
  }
  if (runAttempt !== null && runAttempt !== undefined
    && (!Number.isSafeInteger(runAttempt) || runAttempt < 1 || runAttempt > 100)) {
    errors.push('Candidate workflow run attempt must be an integer from 1 to 100 or null.');
  }
  if (runUrl !== null && runUrl !== undefined) {
    try {
      const url = new URL(runUrl);
      if (url.protocol !== 'https:' || url.hostname !== 'github.com'
        || !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/\d+$/.test(url.pathname)
        || url.search || url.hash) {
        errors.push('Candidate workflow run URL must be an exact GitHub Actions run URL.');
      }
    } catch {
      errors.push('Candidate workflow run URL is invalid.');
    }
  }
  if (typeof preparedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(preparedAt)
    || !Number.isFinite(Date.parse(preparedAt))
    || new Date(Date.parse(preparedAt)).toISOString() !== preparedAt) {
    errors.push('Candidate preparation time must be a canonical UTC ISO timestamp.');
  }
  return errors;
}

function getArtifactEntries(directory, expectedName, expectedVersion) {
  const bundle = inspectArtifactBundle(directory, {
    expectedName,
    expectedVersion,
    requireSignatures: false,
  });
  if (!bundle.ok) throw new Error('Cannot record an invalid candidate artifact bundle: ' + bundle.errors.join(' '));
  const files = [];
  for (const name of [bundle.archive, bundle.sbom, 'SHA256SUMS']) {
    const bytes = readRegularFile(directory, name, name.endsWith('.tgz') ? MAX_ARTIFACT_BYTES : 50 * 1024 * 1024);
    const role = Object.keys(ARTIFACT_ROLES).find((key) => ARTIFACT_ROLES[key](name));
    if (!role) throw new Error('Candidate artifact has no supported role: ' + name);
    files.push({ name, role, size: bytes.length, sha256: digest(bytes) });
  }
  return files.sort((left, right) => left.role.localeCompare(right.role));
}

function unsignedRecord(record) {
  const unsigned = { ...record };
  delete unsigned.recordId;
  delete unsigned.recordDigest;
  return unsigned;
}

export function createPromotionRecord({
  directory,
  repository,
  sourceRef,
  sourceCommit,
  workflowPath = '.github/workflows/release-readiness.yml',
  runId = null,
  runAttempt = null,
  runUrl = null,
  preparedAt = new Date().toISOString(),
  packageName,
  packageVersion,
} = {}) {
  const errors = validateMetadata({
    repository, sourceRef, sourceCommit, workflowPath, runId, runAttempt,
    runUrl, preparedAt, packageName, packageVersion,
  });
  if (errors.length) throw new Error('Candidate promotion metadata is invalid: ' + errors.join(' '));
  if (typeof directory !== 'string' || !directory.trim()) {
    throw new TypeError('A candidate artifact directory is required.');
  }

  const artifacts = getArtifactEntries(directory, packageName, packageVersion);
  const candidateId = packageVersion + '-' + sourceCommit.slice(0, 12);
  const unsigned = {
    schemaVersion: 1,
    recordType: RECORD_TYPE,
    candidate: {
      id: candidateId,
      package: { name: packageName, version: packageVersion },
      source: { repository, ref: sourceRef, commit: sourceCommit },
      preparation: {
        workflowPath,
        runId: runId || null,
        runAttempt: runAttempt ?? null,
        runUrl: runUrl || null,
        preparedAt,
      },
    },
    promotion: {
      fromStage: 'prepared',
      toStage: 'candidate-review',
      status: 'awaiting-human-review',
      approvalCount: 0,
      published: false,
    },
    artifacts,
  };
  const recordDigest = digest(Buffer.from(canonicalize(unsigned), 'utf8'));
  return {
    ...unsigned,
    recordId: recordDigest.slice(0, 24),
    recordDigest,
  };
}

export function inspectPromotionRecord(record) {
  const errors = [];
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return ['Promotion record must be a JSON object.'];
  }
  if (record.schemaVersion !== 1 || record.recordType !== RECORD_TYPE) {
    errors.push('Promotion record schema or record type is unsupported.');
  }

  const candidate = record.candidate;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    errors.push('Promotion record candidate metadata is missing.');
  } else {
    const source = candidate.source;
    const preparation = candidate.preparation;
    const packageInfo = candidate.package;
    if (!source || typeof source !== 'object' || Array.isArray(source)
      || !preparation || typeof preparation !== 'object' || Array.isArray(preparation)
      || !packageInfo || typeof packageInfo !== 'object' || Array.isArray(packageInfo)) {
      errors.push('Promotion record source, preparation or package metadata is malformed.');
    } else {
      errors.push(...validateMetadata({
        repository: source.repository,
        sourceRef: source.ref,
        sourceCommit: source.commit,
        workflowPath: preparation.workflowPath,
        runId: preparation.runId,
        runAttempt: preparation.runAttempt,
        runUrl: preparation.runUrl,
        preparedAt: preparation.preparedAt,
        packageName: packageInfo.name,
        packageVersion: packageInfo.version,
      }));
      const sourceCommit = typeof source.commit === 'string' && COMMIT.test(source.commit) ? source.commit : '';
      if (sourceCommit && typeof packageInfo.version === 'string') {
        const expectedCandidateId = packageInfo.version + '-' + sourceCommit.slice(0, 12);
        if (candidate.id !== expectedCandidateId) errors.push('Promotion record candidate ID does not match its package version and source commit.');
      }
    }
  }

  const promotion = record.promotion;
  if (!promotion || typeof promotion !== 'object' || Array.isArray(promotion)
    || promotion.fromStage !== 'prepared'
    || promotion.toStage !== 'candidate-review'
    || promotion.status !== 'awaiting-human-review'
    || promotion.approvalCount !== 0
    || promotion.published !== false) {
    errors.push('Promotion record must remain an unpublished candidate awaiting human review.');
  }

  if (!Array.isArray(record.artifacts) || record.artifacts.length !== 3) {
    errors.push('Promotion record must describe exactly three candidate artifacts.');
  } else {
    const seen = new Set();
    const roles = new Set();
    for (const artifact of record.artifacts) {
      if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)
        || typeof artifact.name !== 'string' || !SAFE_NAME.test(artifact.name)
        || !Number.isSafeInteger(artifact.size) || artifact.size <= 0 || artifact.size > MAX_ARTIFACT_BYTES
        || typeof artifact.sha256 !== 'string' || !DIGEST.test(artifact.sha256)
        || !Object.hasOwn(ARTIFACT_ROLES, artifact.role)
        || !ARTIFACT_ROLES[artifact.role](artifact.name)) {
        errors.push('Promotion record contains an invalid artifact entry.');
        continue;
      }
      if (seen.has(artifact.name) || roles.has(artifact.role)) {
        errors.push('Promotion record contains duplicate artifact names or roles.');
      }
      seen.add(artifact.name);
      roles.add(artifact.role);
    }
    if (roles.size !== 3) errors.push('Promotion record must include package, SBOM and checksum-manifest roles.');
  }

  if (typeof record.recordDigest !== 'string' || !DIGEST.test(record.recordDigest)
    || typeof record.recordId !== 'string' || record.recordId !== record.recordDigest.slice(0, 24)) {
    errors.push('Promotion record digest or record ID is invalid.');
  } else {
    const expectedDigest = digest(Buffer.from(canonicalize(unsignedRecord(record)), 'utf8'));
    if (record.recordDigest !== expectedDigest) errors.push('Promotion record content digest does not match its canonical contents.');
  }
  return errors;
}

export function verifyPromotionRecord({ directory, recordPath, expectedRepository } = {}) {
  const errors = [];
  if (typeof directory !== 'string' || !directory.trim()
    || typeof recordPath !== 'string' || !recordPath.trim()) {
    return { ok: false, errors: ['Artifact directory and promotion record path are required.'], record: null, verified: [] };
  }
  let recordBytes;
  try {
    const file = path.resolve(recordPath);
    const descriptor = openNoFollowSync(file, { label: 'Promotion record', flags: constants.O_RDONLY });
    try {
      const opened = fstatSync(descriptor);
      const current = lstatSync(file);
      if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
        || current.dev !== opened.dev || current.ino !== opened.ino
        || opened.size <= 0 || opened.size > MAX_RECORD_BYTES) {
        throw new Error('Promotion record must be a regular non-symlink JSON file under 128 KiB.');
      }
      recordBytes = readFileSync(descriptor);
      const after = fstatSync(descriptor);
      if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
        || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
        || after.ctimeMs !== opened.ctimeMs || recordBytes.length !== after.size) {
        throw new Error('Promotion record changed or exceeded its size limit.');
      }
    } finally {
      closeSync(descriptor);
    }
  } catch (cause) {
    return { ok: false, errors: ['Cannot read promotion record: ' + cause.message], record: null, verified: [] };
  }

  let record;
  try {
    record = JSON.parse(recordBytes.toString('utf8'));
  } catch {
    return { ok: false, errors: ['Promotion record is not valid JSON.'], record: null, verified: [] };
  }
  errors.push(...inspectPromotionRecord(record));
  if (expectedRepository && record?.candidate?.source?.repository !== expectedRepository) {
    errors.push('Promotion record belongs to a different repository.');
  }
  if (errors.length) return { ok: false, errors, record, verified: [] };

  const packageInfo = record.candidate.package;
  const bundle = inspectArtifactBundle(directory, {
    expectedName: packageInfo.name,
    expectedVersion: packageInfo.version,
    requireSignatures: false,
  });
  if (!bundle.ok) {
    errors.push(...bundle.errors);
    return { ok: false, errors, record, verified: [] };
  }

  const actual = getArtifactEntries(directory, packageInfo.name, packageInfo.version);
  const byName = new Map(actual.map((entry) => [entry.name, entry]));
  for (const entry of record.artifacts) {
    const found = byName.get(entry.name);
    if (!found || found.size !== entry.size || found.sha256 !== entry.sha256 || found.role !== entry.role) {
      errors.push('Candidate artifact does not match the promotion record: ' + entry.name + '.');
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    record,
    verified: errors.length ? [] : actual,
  };
}

export function writePromotionRecord(recordPath, record) {
  const errors = inspectPromotionRecord(record);
  if (errors.length) throw new Error('Refusing to write an invalid promotion record: ' + errors.join(' '));
  const target = path.resolve(recordPath);
  const parent = path.dirname(target);
  const parentStat = lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) {
    throw new Error('Promotion record destination parent must be a real directory.');
  }
  const name = path.basename(target);
  if (!SAFE_NAME.test(name)) throw new Error('Promotion record destination filename is unsafe.');
  let descriptor;
  let created = false;
  try {
    descriptor = openSync(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0),
      0o600,
    );
    created = true;
    writeFileSync(descriptor, JSON.stringify(record, null, 2) + '\n');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    return target;
  } catch (cause) {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { /* preserve the write failure */ }
    }
    if (created) {
      try { unlinkSync(target); } catch { /* do not mask the original write failure */ }
    }
    throw cause;
  }
}

function readGitValue(args) {
  const result = spawnSync('git', args, {
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 10_000,
    maxBuffer: 16 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (result.error || result.status !== 0) return '';
  return String(result.stdout || '').trim();
}

function inferRepository() {
  const remote = readGitValue(['config', '--get', 'remote.origin.url']);
  const match = remote.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  return match ? match[1] : '';
}

function run() {
  const [command, directoryArgument = 'dist', recordArgument = 'dist-promotion-record.json'] = process.argv.slice(2);
  if (!['create', 'verify'].includes(command)) {
    throw new Error('Usage: node scripts/release-promotion.js <create|verify> [ARTIFACT_DIRECTORY] [RECORD_PATH]');
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const packageInfo = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const directory = path.resolve(directoryArgument);
  const recordPath = path.resolve(recordArgument);

  if (command === 'create') {
    const relativeRecordPath = path.relative(directory, recordPath);
    if (relativeRecordPath === '' || (relativeRecordPath !== '..'
      && !relativeRecordPath.startsWith('..' + path.sep) && !path.isAbsolute(relativeRecordPath))) {
      throw new Error('Promotion record must be stored outside the verified artifact bundle directory.');
    }
    const sourceCommit = process.env.FORGE_CANDIDATE_SOURCE_SHA || readGitValue(['rev-parse', '--verify', 'HEAD']);
    const branch = process.env.FORGE_CANDIDATE_SOURCE_REF
      || ('refs/heads/' + readGitValue(['symbolic-ref', '--short', 'HEAD']));
    const repository = process.env.GITHUB_REPOSITORY || inferRepository();
    const runId = process.env.GITHUB_RUN_ID || null;
    const runAttempt = process.env.GITHUB_RUN_ATTEMPT ? Number(process.env.GITHUB_RUN_ATTEMPT) : null;
    const runUrl = runId && repository ? 'https://github.com/' + repository + '/actions/runs/' + runId : null;
    const record = createPromotionRecord({
      directory,
      repository,
      sourceRef: branch,
      sourceCommit,
      workflowPath: process.env.FORGE_CANDIDATE_WORKFLOW_PATH || '.github/workflows/release-readiness.yml',
      runId,
      runAttempt,
      runUrl,
      packageName: packageInfo.name,
      packageVersion: packageInfo.version,
    });
    writePromotionRecord(recordPath, record);
    const verified = verifyPromotionRecord({ directory, recordPath, expectedRepository: repository });
    if (!verified.ok) throw new Error('Fresh promotion record failed independent verification: ' + verified.errors.join(' '));
    process.stdout.write('Candidate promotion record verified: ' + record.recordId
      + ' · ' + record.candidate.package.name + '@' + record.candidate.package.version
      + ' · source ' + record.candidate.source.commit + ' · awaiting human review. No publication occurred.\n');
    return;
  }

  const verified = verifyPromotionRecord({
    directory,
    recordPath,
    expectedRepository: process.env.GITHUB_REPOSITORY || undefined,
  });
  if (!verified.ok) throw new Error('Candidate promotion record verification failed: ' + verified.errors.join(' '));
  process.stdout.write('Candidate promotion record verified: ' + verified.record.recordId
    + ' · ' + verified.verified.length + ' artifact(s) match · awaiting human review. No publication occurred.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write('Release promotion record failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
