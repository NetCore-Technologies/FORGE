import { constants, closeSync, lstatSync, openSync, unlinkSync, writeFileSync, fsyncSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { inspectArtifactBundle } from './verify-release-artifacts.js';

const FINGERPRINT = /^(?:[A-F0-9]{40}|[A-F0-9]{64})$/i;

function normalizeFingerprint(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : '';
}

function writeSignatureExclusive(directory, name, content) {
  const target = path.join(directory, name);
  const noFollow = constants.O_NOFOLLOW || 0;
  let descriptor;
  try {
    // O_EXCL makes the create-if-absent decision atomically; no path pre-check.
    descriptor = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
  } catch (cause) {
    if (cause?.code === 'EEXIST') throw new Error('Refusing to overwrite an existing signature: ' + name);
    throw cause;
  }
  try {
    writeFileSync(descriptor, content);
    fsyncSync(descriptor);
  } catch (cause) {
    try { unlinkSync(target); } catch { /* keep the original write failure */ }
    throw cause;
  } finally {
    closeSync(descriptor);
  }
}

function createdFingerprint(output) {
  const line = String(output || '').split(/\r?\n/).find((item) => item.startsWith('[GNUPG:] SIG_CREATED '));
  if (!line) return null;
  const fields = line.trim().split(/\s+/);
  const fingerprint = fields[7] || '';
  return FINGERPRINT.test(fingerprint) ? fingerprint.toUpperCase() : null;
}

export function signReleaseArtifacts({
  directory,
  expectedName,
  expectedVersion,
  expectedFingerprint,
  passphrase = '',
  run = spawnSync,
} = {}) {
  const expected = normalizeFingerprint(expectedFingerprint);
  if (!FINGERPRINT.test(expected)) throw new Error('A pinned 40- or 64-character release signing fingerprint is required.');
  if (typeof passphrase !== 'string') throw new TypeError('passphrase must be a string.');
  if (typeof run !== 'function') throw new TypeError('run must be a function.');
  const before = inspectArtifactBundle(directory, { expectedName, expectedVersion });
  if (!before.ok) throw new Error('Refusing to sign an invalid artifact bundle: ' + before.errors.join(' '));
  const names = [before.archive, before.sbom, 'SHA256SUMS'];
  const created = [];
  try {
    for (const name of names) {
      const args = ['--batch', '--yes'];
      if (passphrase) args.push('--pinentry-mode', 'loopback', '--passphrase-fd', '0');
      args.push(
        '--status-fd=2',
        '--local-user', expected + '!',
        '--armor',
        '--detach-sign',
        '--output', '-',
        name,
      );
      const result = run('gpg', args, {
        cwd: directory,
        encoding: 'utf8',
        stdio: 'pipe',
        input: passphrase ? passphrase + '\n' : undefined,
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        shell: false,
      });
      const signerFingerprint = createdFingerprint(result.stderr);
      if (result.error || result.status !== 0 || signerFingerprint !== expected) {
        throw new Error('GPG failed to create a detached signature for ' + name + ' using the pinned key.');
      }
      const signature = Buffer.from(result.stdout || '', 'utf8');
      if (!signature.toString('utf8').startsWith('-----BEGIN PGP SIGNATURE-----')
        || !signature.toString('utf8').includes('-----END PGP SIGNATURE-----')) {
        throw new Error('GPG did not return an ASCII-armored detached signature for ' + name + '.');
      }
      const signatureName = name + '.asc';
      writeSignatureExclusive(directory, signatureName, signature);
      created.push(signatureName);
    }

    const after = inspectArtifactBundle(directory, {
      expectedName,
      expectedVersion,
      expectedFingerprint: expected,
      requireSignatures: true,
      run,
    });
    if (!after.ok) throw new Error('Detached signature verification failed: ' + after.errors.join(' '));
    return {
      ok: true,
      files: created,
      signerFingerprint: expected,
      signatures: after.signerFingerprints,
    };
  } catch (cause) {
    for (const name of created) {
      try { unlinkSync(path.join(directory, name)); } catch { /* preserve the signing failure */ }
    }
    throw cause;
  }
}

function run() {
  const directory = path.resolve(process.argv[2] || 'dist');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let manifest;
  try { manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')); }
  catch (cause) {
    process.stderr.write('Cannot read package manifest: ' + cause.message + '\n');
    process.exitCode = 1;
    return;
  }
  try {
    const result = signReleaseArtifacts({
      directory,
      expectedName: manifest.name,
      expectedVersion: manifest.version,
      expectedFingerprint: process.env.FORGE_RELEASE_SIGNING_FINGERPRINT,
      passphrase: process.env.FORGE_RELEASE_SIGNING_PASSPHRASE || '',
    });
    process.stdout.write('Signed ' + result.files.length + ' release artifacts with pinned key ' + result.signerFingerprint + '.\n');
  } catch (cause) {
    process.stderr.write('Release artifact signing failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
