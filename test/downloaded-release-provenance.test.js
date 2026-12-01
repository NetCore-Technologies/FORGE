import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { verifyBuildProvenance } from '../scripts/verify-build-provenance.js';

const REPOSITORY = 'NetCore-Technologies/FORGE';
const SOURCE_REF = 'refs/tags/v1.2.3';
const WORKFLOW = '.github/workflows/release-assets.yml';
const PREDICATE = 'https://slsa.dev/provenance/v1';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-downloaded-provenance-'));
  const directory = path.join(root, 'downloaded-release');
  mkdirSync(directory);
  const files = [
    'forge-1.2.3.tgz',
    'forge.spdx.json',
    'SHA256SUMS',
    'forge-1.2.3.tgz.asc',
    'forge.spdx.json.asc',
    'SHA256SUMS.asc',
  ];
  const bytes = new Map();
  for (const name of files) {
    const value = Buffer.from('release artifact: ' + name);
    bytes.set(name, value);
    writeFileSync(path.join(directory, name), value);
  }
  const digest = (name) => createHash('sha256').update(bytes.get(name)).digest('hex');
  const run = (command, args, options) => {
    assert.equal(command, 'gh');
    assert.equal(options.shell, false);
    assert.equal(options.timeout, 60_000);
    const name = args[2];
    const statement = {
      predicateType: PREDICATE,
      subject: [{ name, digest: { sha256: digest(name) } }],
      predicate: {
        buildDefinition: { buildType: 'https://netcore-technologies.github.io/FORGE/release/v1' },
        runDetails: { builder: { id: 'https://github.com/actions/runner' } },
      },
    };
    return {
      status: 0,
      stdout: JSON.stringify([{
        attestation: { bundle: 'verified' },
        verificationResult: {
          statement,
          signature: { certificate: { subject: 'https://github.com/NetCore-Technologies/FORGE' } },
          verifiedTimestamps: [{ timestamp: '2026-11-29T00:00:00Z' }],
        },
      }]),
    };
  };
  return {
    root,
    directory,
    files,
    run,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('downloaded release verifier validates each exact artifact digest against GitHub SLSA provenance', () => {
  const f = fixture();
  try {
    const calls = [];
    const report = verifyBuildProvenance({
      directory: f.directory,
      repository: REPOSITORY,
      sourceRef: SOURCE_REF,
      signerWorkflow: WORKFLOW,
      run: (...args) => {
        calls.push(args);
        return f.run(...args);
      },
    });
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(report.verified.length, 6);
    assert.deepEqual(report.errors, []);
    assert.ok(calls.every((call) => {
      const predicateIndex = call[1].indexOf('--predicate-type');
      return predicateIndex >= 0
        && call[1][predicateIndex + 1] === PREDICATE
        && call[1].includes('--deny-self-hosted-runners');
    }));
    assert.deepEqual(report.verified.map((item) => item.file).sort(), [...f.files].sort());
  } finally { f.cleanup(); }
});

test('downloaded release verifier rejects mutable, malformed and untrusted source identities before calling gh', () => {
  const f = fixture();
  try {
    let calls = 0;
    const run = () => { calls += 1; return f.run(); };
    for (const options of [
      { repository: 'https://github.com/NetCore-Technologies/FORGE' },
      { sourceRef: 'refs/heads/latest/development' },
      { signerWorkflow: '../../untrusted.yml' },
    ]) {
      const report = verifyBuildProvenance({
        directory: f.directory,
        repository: REPOSITORY,
        sourceRef: SOURCE_REF,
        signerWorkflow: WORKFLOW,
        run,
        ...options,
      });
      assert.equal(report.ok, false);
      assert.ok(report.errors.length > 0);
    }
    assert.equal(calls, 0);
  } finally { f.cleanup(); }
});

test('downloaded release verifier rejects incomplete or unsafe download directories', () => {
  const f = fixture();
  try {
    rmSync(path.join(f.directory, 'SHA256SUMS.asc'));
    const missing = verifyBuildProvenance({
      directory: f.directory,
      repository: REPOSITORY,
      sourceRef: SOURCE_REF,
      signerWorkflow: WORKFLOW,
      run: f.run,
    });
    assert.equal(missing.ok, false);
    assert.match(missing.errors[0], /all three detached/);
  } finally { f.cleanup(); }
});

test('downloaded release verifier checks that GitHub attestation subjects bind exact downloaded bytes', () => {
  const f = fixture();
  try {
    const report = verifyBuildProvenance({
      directory: f.directory,
      repository: REPOSITORY,
      sourceRef: SOURCE_REF,
      signerWorkflow: WORKFLOW,
      run: (command, args, options) => {
        const result = f.run(command, args, options);
        const records = JSON.parse(result.stdout);
        records[0].verificationResult.statement.subject[0].digest.sha256 = '0'.repeat(64);
        return { status: 0, stdout: JSON.stringify(records) };
      },
    });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((message) => /does not match the actual artifact bytes/.test(message)));
  } finally { f.cleanup(); }
});

test('downloaded release verifier fails closed when GitHub reports invalid or missing provenance', () => {
  const f = fixture();
  try {
    const report = verifyBuildProvenance({
      directory: f.directory,
      repository: REPOSITORY,
      sourceRef: SOURCE_REF,
      signerWorkflow: WORKFLOW,
      run: () => ({ status: 1, stderr: 'no matching attestations' }),
    });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((message) => /GitHub SLSA provenance verification failed/.test(message)));
  } finally { f.cleanup(); }
});
