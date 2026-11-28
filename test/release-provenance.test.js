import test from 'node:test';
import assert from 'node:assert/strict';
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
        return { status: 0, stdout: '[{"verificationResult":{"statement":{"predicateType":"https://slsa.dev/provenance/v1"}}}]', stderr: '' };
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
      repository: 'attacker/repo',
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
