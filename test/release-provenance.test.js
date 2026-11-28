import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyBuildProvenance } from '../scripts/verify-build-provenance.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-provenance-'));
  const directory = path.join(root, 'dist');
  mkdirSync(directory, { mode: 0o700 });
  const names = [
    'netcore-technologies-forge-0.1.0.tgz',
    'forge.spdx.json',
    'SHA256SUMS',
    'netcore-technologies-forge-0.1.0.tgz.asc',
    'forge.spdx.json.asc',
    'SHA256SUMS.asc',
  ];
  for (const name of names) writeFileSync(path.join(directory, name), 'fixture:' + name);
  return { root, directory, names, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function validAttestationOutput(name) {
  const digest = createHash('sha256').update(Buffer.from('fixture:' + name)).digest('hex');
  return JSON.stringify([{
    attestation: { bundle: { mediaType: 'application/vnd.dev.sigstore.bundle+json;version=0.2' } },
    verificationResult: {
      signature: { certificate: { issuer: 'https://token.actions.githubusercontent.com', subject: 'workflow identity' } },
      verifiedTimestamps: [{ kind: 'rekor', timestamp: '2026-11-28T00:00:00Z' }],
      statement: {
        _type: 'https://in-toto.io/Statement/v1',
        subject: [{ name, digest: { sha256: digest } }],
        predicateType: 'https://slsa.dev/provenance/v1',
        predicate: {
          buildDefinition: { buildType: 'https://github.com/actions/attest-build-provenance@v3' },
          runDetails: { builder: { id: 'https://github.com/actions/runner' } },
        },
      },
    },
  }]);
}

const argsFor = (name) => [
  'attestation', 'verify', name,
  '--repo', 'NetCore-Technologies/FORGE',
  '--signer-workflow', 'NetCore-Technologies/FORGE/.github/workflows/release-assets.yml',
  '--source-ref', 'refs/tags/v0.1.0',
  '--predicate-type', 'https://slsa.dev/provenance/v1',
  '--cert-oidc-issuer', 'https://token.actions.githubusercontent.com',
  '--deny-self-hosted-runners',
  '--format', 'json',
];

test('provenance verifier checks every signed bundle subject against the exact repository, workflow and tag', () => {
  const f = fixture();
  const calls = [];
  try {
    const report = verifyBuildProvenance({
      directory: f.directory,
      repository: 'NetCore-Technologies/FORGE',
      sourceRef: 'refs/tags/v0.1.0',
      signerWorkflow: '.github/workflows/release-assets.yml',
      run: (command, args, options) => {
        calls.push({ command, args, options });
        return { status: 0, stdout: validAttestationOutput(args[2]), stderr: '' };
      },
    });
    assert.equal(report.ok, true);
    assert.deepEqual(report.errors, []);
    assert.equal(report.verified.length, 6);
    assert.ok(calls.every((call) => call.command === 'gh' && call.options.shell === false));
    assert.deepEqual(calls.map((call) => call.args), f.names.map(argsFor));
  } finally { f.cleanup(); }
});

test('provenance verifier fails closed for wrong refs, workflow paths and repositories', () => {
  const f = fixture();
  let calls = 0;
  try {
    const invalid = verifyBuildProvenance({
      directory: f.directory,
      repository: 'attacker',
      sourceRef: 'refs/heads/main',
      signerWorkflow: '../untrusted.yml',
      run: () => { calls += 1; return { status: 0, stdout: '[]' }; },
    });
    assert.equal(invalid.ok, false);
    assert.equal(calls, 0);
    assert.ok(invalid.errors.some((message) => message.includes('owner/repository')));
    assert.ok(invalid.errors.some((message) => message.includes('semantic-version tag ref')));
    assert.ok(invalid.errors.some((message) => message.includes('safe path')));
  } finally { f.cleanup(); }
});

test('provenance verifier rejects unsigned, incomplete and symlinked subject bundles', () => {
  const f = fixture();
  let calls = 0;
  try {
    rmSync(path.join(f.directory, 'SHA256SUMS.asc'));
    const incomplete = verifyBuildProvenance({
      directory: f.directory,
      repository: 'NetCore-Technologies/FORGE',
      sourceRef: 'refs/tags/v0.1.0',
      signerWorkflow: '.github/workflows/release-assets.yml',
      run: () => { calls += 1; return { status: 0, stdout: '[]' }; },
    });
    assert.equal(incomplete.ok, false);
    assert.ok(incomplete.errors.some((message) => message.includes('all three detached')));
    writeFileSync(path.join(f.directory, 'SHA256SUMS.asc'), 'sig');
    const link = path.join(f.root, 'linked.tgz');
    symlinkSync(path.join(f.directory, f.names[0]), link);
    rmSync(path.join(f.directory, f.names[0]));
    symlinkSync(link, path.join(f.directory, f.names[0]));
    const symlinked = verifyBuildProvenance({
      directory: f.directory,
      repository: 'NetCore-Technologies/FORGE',
      sourceRef: 'refs/tags/v0.1.0',
      signerWorkflow: '.github/workflows/release-assets.yml',
      run: () => { calls += 1; return { status: 0, stdout: '[]' }; },
    });
    assert.equal(symlinked.ok, false);
    assert.ok(symlinked.errors.some((message) => message.includes('non-symlink')));
    assert.equal(calls, 0);
  } finally { f.cleanup(); }
});

test('provenance verifier rejects a statement whose subject digest does not match the artifact bytes', () => {
  const f = fixture();
  try {
    const tampered = JSON.parse(validAttestationOutput(f.names[0]));
    tampered[0].verificationResult.statement.subject[0].digest.sha256 = '0'.repeat(64);
    const report = verifyBuildProvenance({
      directory: f.directory,
      repository: 'NetCore-Technologies/FORGE',
      sourceRef: 'refs/tags/v0.1.0',
      signerWorkflow: '.github/workflows/release-assets.yml',
      run: () => ({ status: 0, stdout: JSON.stringify(tampered), stderr: '' }),
    });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((message) => message.includes('subject digest does not match')));
  } finally { f.cleanup(); }
});

test('provenance verifier rejects missing trusted certificate evidence', () => {
  const f = fixture();
  try {
    const missingCert = JSON.parse(validAttestationOutput(f.names[0]));
    delete missingCert[0].verificationResult.signature.certificate;
    const report = verifyBuildProvenance({
      directory: f.directory,
      repository: 'NetCore-Technologies/FORGE',
      sourceRef: 'refs/tags/v0.1.0',
      signerWorkflow: '.github/workflows/release-assets.yml',
      run: () => ({ status: 0, stdout: JSON.stringify(missingCert), stderr: '' }),
    });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((message) => message.includes('trusted certificate or transparency timestamp')));
  } finally { f.cleanup(); }
});

test('provenance verifier rejects failed gh verification and malformed result JSON', () => {
  const f = fixture();
  try {
    const failed = verifyBuildProvenance({
      directory: f.directory,
      repository: 'NetCore-Technologies/FORGE',
      sourceRef: 'refs/tags/v0.1.0',
      signerWorkflow: '.github/workflows/release-assets.yml',
      run: () => ({ status: 1, stdout: '', stderr: 'not attested' }),
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.verified.length, 0);
    const malformed = verifyBuildProvenance({
      directory: f.directory,
      repository: 'NetCore-Technologies/FORGE',
      sourceRef: 'refs/tags/v0.1.0',
      signerWorkflow: '.github/workflows/release-assets.yml',
      run: () => ({ status: 0, stdout: 'not-json', stderr: '' }),
    });
    assert.equal(malformed.ok, false);
    assert.ok(malformed.errors.some((message) => message.includes('invalid JSON')));
  } finally { f.cleanup(); }
});
