import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectArtifactBundle } from '../scripts/verify-release-artifacts.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-artifacts-'));
  const directory = path.join(root, 'dist');
  mkdirSync(directory, { mode: 0o700 });
  const archive = Buffer.from('fake but deterministic package archive');
  const sbom = Buffer.from(JSON.stringify({
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: 'FORGE release candidate SBOM',
    documentNamespace: 'https://example.invalid/spdx/forge-fixture',
    creationInfo: { creators: ['Tool: npm'] },
    packages: [{ name: '@netcore-technologies/forge', versionInfo: '0.1.0', SPDXID: 'SPDXRef-Package' }],
  }));
  const archiveName = 'netcore-technologies-forge-0.1.0.tgz';
  const sbomName = 'forge.spdx.json';
  writeFileSync(path.join(directory, archiveName), archive);
  writeFileSync(path.join(directory, sbomName), sbom);
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  writeFileSync(path.join(directory, 'SHA256SUMS'), [
    digest(archive) + '  ' + archiveName,
    digest(sbom) + '  ' + sbomName,
    '',
  ].join('\n'));
  return { root, directory, archiveName, sbomName, archive, sbom, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('artifact verifier accepts a complete package, SPDX SBOM and matching checksums', () => {
  const f = fixture();
  try {
    const report = inspectArtifactBundle(f.directory, { expectedName: '@netcore-technologies/forge', expectedVersion: '0.1.0' });
    assert.equal(report.ok, true);
    assert.deepEqual(report.errors, []);
    assert.equal(report.archive, f.archiveName);
    assert.equal(report.sbom, f.sbomName);
  } finally { f.cleanup(); }
});

test('artifact verifier detects tampering and incomplete checksum coverage', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.directory, f.archiveName), 'tampered package archive');
    const report = inspectArtifactBundle(f.directory);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((message) => message.includes('checksum mismatch')));
    writeFileSync(path.join(f.directory, f.archiveName), f.archive);
    writeFileSync(path.join(f.directory, 'SHA256SUMS'), '0'.repeat(64) + '  ' + f.archiveName + '\n');
    const invalid = inspectArtifactBundle(f.directory);
    assert.ok(invalid.errors.some((message) => message.includes('exactly two checksum records')));
  } finally { f.cleanup(); }
});

test('artifact verifier rejects symlinked files, unexpected entries and malformed SBOMs', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'outside'), 'not an artifact');
    symlinkSync(path.join(f.root, 'outside'), path.join(f.directory, 'linked.tgz'));
    const symlinkReport = inspectArtifactBundle(f.directory);
    assert.equal(symlinkReport.ok, false);
    assert.ok(symlinkReport.errors.some((message) => message.includes('exactly one .tgz')));
    rmSync(path.join(f.directory, 'linked.tgz'));
    writeFileSync(path.join(f.directory, 'unexpected.txt'), 'extra');
    const extraReport = inspectArtifactBundle(f.directory);
    assert.ok(extraReport.errors.some((message) => message.includes('unexpected file')));
    rmSync(path.join(f.directory, 'unexpected.txt'));
    writeFileSync(path.join(f.directory, f.sbomName), JSON.stringify({ spdxVersion: 'SPDX-1.2', packages: [] }));
    const badSbom = inspectArtifactBundle(f.directory);
    assert.ok(badSbom.errors.some((message) => message.includes('SPDX 2.x')));
  } finally { f.cleanup(); }
});

test('artifact verifier rejects directories and symlinked artifact roots', () => {
  const f = fixture();
  try {
    const link = path.join(f.root, 'dist-link');
    symlinkSync(f.directory, link, 'dir');
    assert.equal(inspectArtifactBundle(link).ok, false);
    assert.equal(inspectArtifactBundle(path.join(f.root, 'missing')).ok, false);
  } finally { f.cleanup(); }
});

test('artifact verifier rejects an SPDX document for another package version', () => {
  const f = fixture();
  try {
    const report = inspectArtifactBundle(f.directory, {
      expectedName: '@netcore-technologies/forge',
      expectedVersion: '9.9.9',
    });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((message) => message.includes('does not describe the expected package')));
  } finally { f.cleanup(); }
});


test('artifact verifier requires all detached signatures and pins the signer fingerprint', () => {
  const f = fixture();
  const fingerprint = 'A'.repeat(40);
  try {
    const missing = inspectArtifactBundle(f.directory, {
      expectedName: '@netcore-technologies/forge',
      expectedVersion: '0.1.0',
      expectedFingerprint: fingerprint,
      requireSignatures: true,
    });
    assert.equal(missing.ok, false);
    assert.ok(missing.errors.some((message) => message.includes('missing one or more required')));
  } finally { f.cleanup(); }
});

test('artifact verifier rejects a partial detached signature set', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.directory, f.archiveName + '.asc'), 'signature');
    const report = inspectArtifactBundle(f.directory);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((message) => message.includes('all three detached .asc signatures or none')));
  } finally { f.cleanup(); }
});
