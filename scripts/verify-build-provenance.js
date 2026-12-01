import { constants, closeSync, fstatSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { openNoFollowSync } from '../src/safe-fs.js';
import { spawnSync } from 'node:child_process';

const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MAX_SBOM_BYTES = 50 * 1024 * 1024;
const MAX_CHECKSUM_BYTES = 64 * 1024;
const MAX_SIGNATURE_BYTES = 1024 * 1024;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW = /^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/;
const RELEASE_REF = /^refs\/tags\/v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SLSA_PREDICATE = 'https://slsa.dev/provenance/v1';

function validateArtifact(directory, name, maximumBytes) {
  if (!SAFE_NAME.test(name) || name === '.' || name === '..') throw new Error('Unsafe provenance subject filename: ' + name);
  const file = path.join(directory, name);
  const descriptor = openNoFollowSync(file, { label: 'Provenance subject', flags: constants.O_RDONLY });
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size <= 0 || opened.size > maximumBytes) {
      throw new Error('Provenance subject must be a regular non-symlink file within its size limit: ' + name);
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
      throw new Error('Provenance subject changed during validation: ' + name);
    }
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    closeSync(descriptor);
  }
}

function expectedSubjects(directory) {
  const info = lstatSync(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Provenance artifact path must be a real directory.');
  const entries = readdirSync(directory);
  const archives = entries.filter((name) => name.endsWith('.tgz'));
  const sboms = entries.filter((name) => name.endsWith('.spdx.json'));
  if (archives.length !== 1) throw new Error('Provenance verification requires exactly one package archive.');
  if (sboms.length !== 1) throw new Error('Provenance verification requires exactly one SPDX SBOM.');
  if (!entries.includes('SHA256SUMS')) throw new Error('Provenance verification requires SHA256SUMS.');
  const signatures = [archives[0] + '.asc', sboms[0] + '.asc', 'SHA256SUMS.asc'];
  if (signatures.some((name) => !entries.includes(name))) {
    throw new Error('Provenance verification requires all three detached .asc signatures.');
  }
  const allowed = new Set([archives[0], sboms[0], 'SHA256SUMS', ...signatures]);
  for (const entry of entries) {
    if (!SAFE_NAME.test(entry) || !allowed.has(entry)) {
      throw new Error('Unexpected or unsafe provenance bundle entry: ' + entry);
    }
  }
  return [
    { name: archives[0], maximumBytes: MAX_ARCHIVE_BYTES },
    { name: sboms[0], maximumBytes: MAX_SBOM_BYTES },
    { name: 'SHA256SUMS', maximumBytes: MAX_CHECKSUM_BYTES },
    ...signatures.map((name) => ({ name, maximumBytes: MAX_SIGNATURE_BYTES })),
  ];
}

export function verifyBuildProvenance({
  directory,
  repository,
  sourceRef,
  signerWorkflow,
  run = spawnSync,
} = {}) {
  const errors = [];
  if (typeof repository !== 'string' || !REPOSITORY.test(repository)) {
    errors.push('A valid owner/repository identity is required for provenance verification.');
  }
  if (typeof sourceRef !== 'string' || !RELEASE_REF.test(sourceRef)) {
    errors.push('Provenance source ref must be an exact v-prefixed semantic-version tag ref.');
  }
  if (typeof signerWorkflow !== 'string' || !WORKFLOW.test(signerWorkflow)) {
    errors.push('Signer workflow must be a safe path under .github/workflows/.');
  }
  if (typeof run !== 'function') errors.push('Provenance runner must be a function.');
  if (errors.length) return { ok: false, repository, sourceRef, signerWorkflow, verified: [], errors };

  let subjects;
  try { subjects = expectedSubjects(directory); }
  catch (cause) {
    return { ok: false, repository, sourceRef, signerWorkflow, verified: [], errors: [cause.message] };
  }

  const validatedSubjects = [];
  for (const subject of subjects) {
    try {
      const digest = validateArtifact(directory, subject.name, subject.maximumBytes);
      validatedSubjects.push({ ...subject, digest });
    } catch (cause) {
      errors.push(cause.message);
    }
  }
  if (errors.length) {
    return { ok: false, repository, sourceRef, signerWorkflow, verified: [], errors };
  }

  const verified = [];
  for (const subject of validatedSubjects) {
    const args = [
      'attestation', 'verify', subject.name,
      '--repo', repository,
      '--signer-workflow', repository + '/' + signerWorkflow,
      '--source-ref', sourceRef,
      '--predicate-type', SLSA_PREDICATE,
      '--cert-oidc-issuer', 'https://token.actions.githubusercontent.com',
      '--deny-self-hosted-runners',
      '--format', 'json',
    ];
    const result = run('gh', args, {
      cwd: directory,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 60_000,
      maxBuffer: 5 * 1024 * 1024,
      windowsHide: true,
      shell: false,
    });
    if (result.error || result.status !== 0) {
      errors.push('GitHub SLSA provenance verification failed for ' + subject.name + '.');
      continue;
    }
    let records;
    try {
      records = JSON.parse(result.stdout || '');
      if (!Array.isArray(records) || records.length === 0) {
        throw new Error('expected a non-empty verification result array');
      }
    } catch (cause) {
      errors.push('GitHub provenance verifier returned invalid JSON for ' + subject.name + ': ' + cause.message);
      continue;
    }
    let subjectVerified = true;
    for (const record of records) {
      const verification = record?.verificationResult;
      const statement = verification?.statement;
      const certificate = verification?.signature?.certificate;
      const timestamps = verification?.verifiedTimestamps;
      const predicate = statement?.predicate;
      const builder = predicate?.runDetails?.builder;
      const buildDefinition = predicate?.buildDefinition;
      if (!record?.attestation || !statement || statement.predicateType !== SLSA_PREDICATE) {
        errors.push('Verified provenance result is missing the expected SLSA v1 statement for ' + subject.name + '.');
        subjectVerified = false;
        continue;
      }
      if (!certificate || typeof certificate !== 'object' || Object.keys(certificate).length === 0
        || !Array.isArray(timestamps) || timestamps.length === 0) {
        errors.push('Verified provenance result is missing trusted certificate or transparency timestamp evidence for ' + subject.name + '.');
        subjectVerified = false;
      }
      if (typeof buildDefinition?.buildType !== 'string' || !buildDefinition.buildType.trim()
        || typeof builder?.id !== 'string' || !builder.id.trim()) {
        errors.push('SLSA v1 provenance statement is missing its build type or builder identity for ' + subject.name + '.');
        subjectVerified = false;
      }
      const matchingSubject = Array.isArray(statement.subject) && statement.subject.some((entry) =>
        typeof entry?.name === 'string'
        && path.basename(entry.name) === subject.name
        && entry.digest?.sha256 === subject.digest
      );
      if (!matchingSubject) {
        errors.push('SLSA provenance subject digest does not match the actual artifact bytes for ' + subject.name + '.');
        subjectVerified = false;
      }
    }
    if (!subjectVerified) continue;
    verified.push({
      file: subject.name,
      sha256: subject.digest,
      predicateType: SLSA_PREDICATE,
      signerWorkflow,
      sourceRef,
      attestations: records.length,
    });
  }
  return { ok: errors.length === 0 && verified.length === subjects.length, repository, sourceRef, signerWorkflow, verified, errors };
}

function run() {
  const directory = path.resolve(process.argv[2] || 'dist');
  const workflow = process.argv[3] || process.env.FORGE_PROVENANCE_SIGNER_WORKFLOW || '';
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let manifest;
  try { manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')); }
  catch (cause) {
    process.stderr.write('Cannot read package manifest: ' + cause.message + String.fromCharCode(10));
    process.exitCode = 1;
    return;
  }
  const report = verifyBuildProvenance({
    directory,
    repository: process.env.GITHUB_REPOSITORY,
    sourceRef: process.env.GITHUB_REF,
    signerWorkflow: workflow,
  });
  const expectedRef = 'refs/tags/v' + manifest.version;
  if (report.sourceRef !== expectedRef) {
    report.ok = false;
    report.errors.push('Attested source ref must match package.json version ' + expectedRef + '.');
  }
  if (!report.ok) {
    process.stderr.write(report.errors.join(String.fromCharCode(10)) + String.fromCharCode(10));
    process.exitCode = 1;
    return;
  }
  process.stdout.write('Verified SLSA provenance for ' + report.verified.length + ' release subjects from '
    + report.sourceRef + ' using ' + report.signerWorkflow + '. No publish action was performed.' + String.fromCharCode(10));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write('Build provenance verification failed: ' + cause.message + String.fromCharCode(10));
    process.exitCode = 1;
  }
}
