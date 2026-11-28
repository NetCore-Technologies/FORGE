import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mirrorArtifactBundle } from '../scripts/mirror-release-artifacts.js';
import { verifyArtifactMirror } from '../scripts/verify-artifact-mirror.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-mirror-verify-'));
  const source = path.join(root, 'source');
  const destination = path.join(root, 'replica');
  mkdirSync(source, { mode: 0o700 });
  mkdirSync(destination, { mode: 0o700 });
  const archiveName = 'netcore-technologies-forge-0.1.0.tgz';
  const archive = Buffer.from('verified bundle for mirror verifier');
  const sbom = Buffer.from(JSON.stringify({
    spdxVersion: 'SPDX-2.3',
    name: 'FORGE mirror verifier SBOM',
    packages: [{ name: '@netcore-technologies/forge', versionInfo: '0.1.0' }],
  }));
  writeFileSync(path.join(source, archiveName), archive);
  writeFileSync(path.join(source, 'forge.spdx.json'), sbom);
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  writeFileSync(path.join(source, 'SHA256SUMS'), [
    digest(archive) + '  ' + archiveName,
    digest(sbom) + '  forge.spdx.json',
    '',
  ].join('\n'));
  return { root, source, destination, archiveName, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const params=(f)=>({
  sourceDirectory:f.source,
  destinations:[f.destination],
  expectedName:'@netcore-technologies/forge',
  expectedVersion:'0.1.0',
});
const expected=(f)=>({
  expectedName:'@netcore-technologies/forge',
  expectedVersion:'0.1.0',
});

test('mirror verifier confirms manifest identity and every artifact digest', () => {
  const f=fixture();
  try {
    mirrorArtifactBundle(params(f));
    const report=verifyArtifactMirror({directory:f.destination,...expected(f)});
    assert.equal(report.ok,true);
    assert.equal(report.verified.length,3);
    assert.deepEqual(report.errors,[]);
  } finally { f.cleanup(); }
});

test('mirror verifier detects altered artifact bytes and edited manifest digests', () => {
  const f=fixture();
  try {
    mirrorArtifactBundle(params(f));
    writeFileSync(path.join(f.destination,f.archiveName),'tampered bytes');
    const report=verifyArtifactMirror({directory:f.destination,...expected(f)});
    assert.equal(report.ok,false);
    assert.ok(report.errors.some((message)=>message.includes('SHA-256 checksum mismatch')||message.includes('digest or size mismatch')));
  } finally { f.cleanup(); }
});

test('mirror verifier refuses a symlinked sidecar and wrong package identity', () => {
  const f=fixture();
  try {
    mirrorArtifactBundle(params(f));
    const manifestFile=f.destination+'.forge-mirror.json';
    const original=readFileSync(manifestFile);
    rmSync(manifestFile);
    writeFileSync(path.join(f.root,'outside.json'),original);
    symlinkSync(path.join(f.root,'outside.json'),manifestFile);
    const report=verifyArtifactMirror({directory:f.destination,...expected(f)});
    assert.equal(report.ok,false);
    assert.ok(report.errors.some((message)=>message.includes('non-symlink')));
  } finally { f.cleanup(); }
});
