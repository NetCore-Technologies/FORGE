import test from 'node:test';
import assert from 'node:assert/strict';
import { signReleaseArtifacts } from '../scripts/sign-release-artifacts.js';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

function bundle() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-signature-test-'));
  const directory = path.join(root, 'dist');
  mkdirSync(directory, { mode: 0o700 });
  const archive = Buffer.from('test package archive');
  const sbom = Buffer.from(JSON.stringify({
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: 'FORGE signing test SBOM',
    documentNamespace: 'https://example.invalid/spdx/forge-signature-test',
    creationInfo: { creators: ['Tool: npm'] },
    packages: [{ name: '@netcore-technologies/forge', versionInfo: '0.1.0', SPDXID: 'SPDXRef-Package' }],
  }));
  const archiveName = 'forge-0.1.0.tgz';
  const sbomName = 'forge.spdx.json';
  writeFileSync(path.join(directory, archiveName), archive);
  writeFileSync(path.join(directory, sbomName), sbom);
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  writeFileSync(path.join(directory, 'SHA256SUMS'), [
    digest(archive) + '  ' + archiveName,
    digest(sbom) + '  ' + sbomName,
    '',
  ].join('\n'));
  return { root, directory, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('signer creates and independently verifies three ASCII-armored detached signatures', () => {
  const f = bundle();
  const fingerprint = 'A'.repeat(40);
  const calls = [];
  try {
    const run = (command, args, options) => {
      calls.push({ command, args, options });
      if (args.includes('--detach-sign')) {
        return {
          status: 0,
          stdout: '-----BEGIN PGP SIGNATURE-----\nmock-signature\n-----END PGP SIGNATURE-----\n',
          stderr: '[GNUPG:] SIG_CREATED D 22 10 00 1764319350 ' + fingerprint + '\n',
        };
      }
      if (args.includes('--verify')) {
        return {
          status: 0,
          stdout: '[GNUPG:] VALIDSIG ' + fingerprint + ' 2026-11-28 1764319350 0 4 0 22 10 00\n',
          stderr: '',
        };
      }
      throw new Error('Unexpected GPG invocation');
    };
    const result = signReleaseArtifacts({
      directory: f.directory,
      expectedName: '@netcore-technologies/forge',
      expectedVersion: '0.1.0',
      expectedFingerprint: fingerprint,
      passphrase: 'test-passphrase',
      run,
    });
    assert.equal(result.ok, true);
    assert.equal(result.files.length, 3);
    assert.ok(result.files.every((name) => readFileSync(path.join(f.directory, name), 'utf8').includes('BEGIN PGP SIGNATURE')));
    assert.equal(calls.filter((call) => call.args.includes('--detach-sign')).length, 3);
    assert.equal(calls.filter((call) => call.args.includes('--verify')).length, 3);
    assert.ok(calls.every((call) => call.command === 'gpg' && call.options.shell === false));
    assert.ok(calls.filter((call) => call.args.includes('--detach-sign')).every((call) => call.options.input === 'test-passphrase\n'));
  } finally { f.cleanup(); }
});

test('signer refuses mismatched identities and removes signatures after failed verification', () => {
  const f = bundle();
  const fingerprint = 'A'.repeat(40);
  let verifyCalls = 0;
  try {
    assert.throws(() => signReleaseArtifacts({
      directory: f.directory,
      expectedName: '@netcore-technologies/forge',
      expectedVersion: '9.9.9',
      expectedFingerprint: fingerprint,
      run: () => { throw new Error('GPG must not run on an invalid bundle'); },
    }), /invalid artifact bundle/);

    assert.throws(() => signReleaseArtifacts({
      directory: f.directory,
      expectedName: '@netcore-technologies/forge',
      expectedVersion: '0.1.0',
      expectedFingerprint: fingerprint,
      run: (_command, args) => {
        if (args.includes('--detach-sign')) {
          return {
            status: 0,
            stdout: '-----BEGIN PGP SIGNATURE-----\nmock\n-----END PGP SIGNATURE-----\n',
            stderr: '[GNUPG:] SIG_CREATED D 22 10 00 1764319350 ' + fingerprint + '\n',
          };
        }
        verifyCalls += 1;
        return {
          status: 0,
          stdout: '[GNUPG:] VALIDSIG ' + 'B'.repeat(40) + ' 2026-11-28 1764319350 0 4 0 22 10 00\n',
          stderr: '',
        };
      },
    }), /unexpected signing key/);
    assert.equal(verifyCalls, 3);
    assert.equal(readdirSync(f.directory).some((name) => name.endsWith('.asc')), false);
  } finally { f.cleanup(); }
});

test('signer requires a pinned fingerprint and does not create files when the key is untrusted', () => {
  const f = bundle();
  let calls = 0;
  try {
    assert.throws(() => signReleaseArtifacts({
      directory: f.directory,
      expectedName: '@netcore-technologies/forge',
      expectedVersion: '0.1.0',
      expectedFingerprint: '',
      run: () => { calls += 1; },
    }), /pinned .*fingerprint/);
    assert.equal(calls, 0);
  } finally { f.cleanup(); }
});
