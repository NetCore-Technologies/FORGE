import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SEMVER = /^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$/;
const FINGERPRINT = /^(?:[A-F0-9]{40}|[A-F0-9]{64})$/;

export function inspectSignedTagEvidence({
  tagName,
  packageVersion,
  objectType,
  signatureValid,
  signerFingerprint,
  expectedFingerprint,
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
  const actual = typeof signerFingerprint === 'string' ? signerFingerprint.replace(/\\s+/g, '').toUpperCase() : '';
  const expected = typeof expectedFingerprint === 'string' ? expectedFingerprint.replace(/\\s+/g, '').toUpperCase() : '';
  if (!FINGERPRINT.test(expected)) errors.push('A pinned 40- or 64-character release signing fingerprint is required.');
  if (!FINGERPRINT.test(actual)) errors.push('Git did not report a valid signing-key fingerprint.');
  else if (FINGERPRINT.test(expected) && actual !== expected) errors.push('Release tag was signed by an unexpected key fingerprint.');
  return {
    ok: errors.length === 0,
    tag: tagName,
    version,
    annotated: objectType === 'tag',
    signed: signatureValid === true && FINGERPRINT.test(actual),
    signerFingerprint: FINGERPRINT.test(actual) ? actual : null,
    errors,
  };
}

export function verifyReleaseTag({
  tagName,
  packageVersion,
  expectedFingerprint,
  cwd = process.cwd(),
  run = spawnSync,
} = {}) {
  const expected = typeof expectedFingerprint === 'string'
    ? expectedFingerprint.replace(/\\s+/g, '').toUpperCase()
    : '';
  const version = typeof tagName === 'string' && tagName.startsWith('v') ? tagName.slice(1) : '';
  if (!SEMVER.test(version) || !SEMVER.test(packageVersion || '') || version !== packageVersion) {
    return inspectSignedTagEvidence({
      tagName, packageVersion, objectType: null, signatureValid: false,
      signerFingerprint: null, expectedFingerprint: expected,
    });
  }
  if (!FINGERPRINT.test(expected)) {
    return inspectSignedTagEvidence({
      tagName, packageVersion, objectType: null, signatureValid: false,
      signerFingerprint: null, expectedFingerprint: expected,
    });
  }
  const options = { cwd, encoding: 'utf8', stdio: 'pipe', timeout: 15000, windowsHide: true, shell: false };
  const object = run('git', ['cat-file', '-t', `refs/tags/${tagName}`], options);
  if (object.error || object.status !== 0) {
    return inspectSignedTagEvidence({
      tagName, packageVersion, objectType: null, signatureValid: false,
      signerFingerprint: null, expectedFingerprint: expected,
    });
  }
  const objectType = (object.stdout || '').trim();
  if (objectType !== 'tag') {
    return inspectSignedTagEvidence({
      tagName, packageVersion, objectType, signatureValid: false,
      signerFingerprint: null, expectedFingerprint: expected,
    });
  }
  const verified = run('git', ['verify-tag', '--raw', tagName], options);
  const output = `${verified.stdout || ''}\\n${verified.stderr || ''}`;
  const fingerprint = output.match(/^\\[GNUPG:\\] VALIDSIG ([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})(?:\\s|$)/m)?.[1];
  return inspectSignedTagEvidence({
    tagName,
    packageVersion,
    objectType,
    signatureValid: verified.status === 0 && !verified.error && Boolean(fingerprint),
    signerFingerprint: fingerprint || null,
    expectedFingerprint: expected,
  });
}

function run() {
  const tagName = process.argv[2] || '';
  const manifest = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8'));
  const report = verifyReleaseTag({
    tagName,
    packageVersion: manifest.version,
    expectedFingerprint: process.env.FORGE_RELEASE_SIGNING_FINGERPRINT,
  });
  if (!report.ok) {
    process.stderr.write(report.errors.join('\\n') + '\\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`Verified annotated signed tag ${report.tag} with pinned signer ${report.signerFingerprint}.\\n`);
  process.stdout.write('No release or publication action was performed.\\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write(`Release tag verification failed: ${cause.message}\\n`);
    process.exitCode = 1;
  }
}
