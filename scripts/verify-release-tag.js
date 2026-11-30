import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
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
  return inspectSignedTagEvidence({
    tagName,
    packageVersion,
    objectType,
    signatureValid: true,
    signerFingerprint: fingerprint,
    expectedFingerprint: expected,
    baseRef,
    ancestryVerified: !ancestry.error && ancestry.status === 0,
  });
}
function run() {
  const tagName = process.argv[2] || '';
  const manifest = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8'));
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
  process.stdout.write('No release or publication action was performed.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write(`Release tag verification failed: ${cause.message}\n`);
    process.exitCode = 1;
  }
}
