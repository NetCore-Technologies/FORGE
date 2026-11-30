import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mirrorArtifactBundle } from '../scripts/mirror-release-artifacts.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-mirror-'));
  const source = path.join(root, 'source');
  const first = path.join(root, 'mirror-a');
  const second = path.join(root, 'mirror-b');
  for (const directory of [source, first, second]) mkdirSync(directory, { mode: 0o700 });
  const archiveName = 'netcore-technologies-forge-0.1.0.tgz';
  const sbomName = 'forge.spdx.json';
  const archive = Buffer.from('deterministic release archive fixture');
  const sbom = Buffer.from(JSON.stringify({
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: 'FORGE mirror fixture SBOM',
    documentNamespace: 'https://example.invalid/spdx/forge-mirror-fixture',
    creationInfo: { creators: ['Tool: npm'] },
    packages: [{
      name: '@netcore-technologies/forge',
      versionInfo: '0.1.0',
      SPDXID: 'SPDXRef-Package',
    }],
  }));
  writeFileSync(path.join(source, archiveName), archive);
  writeFileSync(path.join(source, sbomName), sbom);
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  writeFileSync(path.join(source, 'SHA256SUMS'), [
    digest(archive) + '  ' + archiveName,
    digest(sbom) + '  ' + sbomName,
    '',
  ].join('\n'));
  return { root, source, first, second, archiveName, sbomName, archive, sbom, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const options = (f, destinations = [f.first, f.second]) => ({
  sourceDirectory: f.source,
  destinations,
  expectedName: '@netcore-technologies/forge',
  expectedVersion: '0.1.0',
});

test('artifact mirror replicates a verified bundle to multiple independent directories', () => {
  const f = fixture();
  try {
    const report = mirrorArtifactBundle(options(f));
    assert.equal(report.ok, true);
    assert.equal(report.files.length, 3);
    assert.equal(report.destinations.length, 2);
    for (const destination of [f.first, f.second]) {
      assert.deepEqual(readdirSync(destination).sort(), [f.archiveName, 'SHA256SUMS', f.sbomName].sort());
      assert.deepEqual(readFileSync(path.join(destination, f.archiveName)), f.archive);
      assert.deepEqual(readFileSync(path.join(destination, f.sbomName)), f.sbom);
    }
    assert.equal(report.destinations[0].copied.length, 3);
    assert.equal(report.destinations[1].copied.length, 3);
    for (const destination of [f.first, f.second]) {
      const manifestFile = destination + '.forge-mirror.json';
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
      assert.equal(manifest.schemaVersion, 1);
      assert.deepEqual(manifest.package, { name: '@netcore-technologies/forge', version: '0.1.0' });
      assert.equal(manifest.files.length, 3);
      assert.ok(manifest.files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256)));
    }
  } finally { f.cleanup(); }
});

test('artifact mirror is idempotent when every existing replica has identical bytes', () => {
  const f = fixture();
  try {
    mirrorArtifactBundle(options(f));
    const report = mirrorArtifactBundle(options(f));
    assert.equal(report.destinations[0].copied.length, 0);
    assert.equal(report.destinations[0].alreadyPresent.length, 3);
    assert.equal(report.destinations[1].alreadyPresent.length, 3);
    assert.equal(report.destinations[0].manifestFile, f.first + '.forge-mirror.json');
  } finally { f.cleanup(); }
});

test('artifact mirror refuses conflicting content and leaves every destination unchanged', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.second, f.archiveName), 'different bytes');
    assert.throws(() => mirrorArtifactBundle(options(f)), /different version of/);
    assert.deepEqual(readdirSync(f.first), []);
    assert.deepEqual(readdirSync(f.second), [f.archiveName]);
    assert.equal(readFileSync(path.join(f.second, f.archiveName), 'utf8'), 'different bytes');
  } finally { f.cleanup(); }
});

test('artifact mirror rejects symlink roots and unexpected destination files', () => {
  const f = fixture();
  try {
    const link = path.join(f.root, 'mirror-link');
    symlinkSync(f.first, link, 'dir');
    assert.throws(() => mirrorArtifactBundle(options(f, [link])), /real directory/);
    writeFileSync(path.join(f.second, 'unrelated.txt'), 'do not overwrite');
    assert.throws(() => mirrorArtifactBundle(options(f)), /unrelated files/);
    assert.deepEqual(readdirSync(f.first), []);
  } finally { f.cleanup(); }
});

test('artifact mirror rejects duplicate, overlapping and excessive destinations', () => {
  const f = fixture();
  try {
    assert.throws(() => mirrorArtifactBundle(options(f, [f.first, f.first])), /unique/);
    assert.throws(() => mirrorArtifactBundle(options(f, [f.root])), /overlapping/);
    const tooMany = Array.from({ length: 9 }, (_, index) => {
      const directory = path.join(f.root, 'extra-' + index);
      mkdirSync(directory);
      return directory;
    });
    assert.throws(() => mirrorArtifactBundle(options(f, tooMany)), /between 1 and 8/);
  } finally { f.cleanup(); }
});

test('artifact mirror validates the source bundle before writing any destination', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.source, f.archiveName), 'tampered source');
    assert.throws(() => mirrorArtifactBundle(options(f)), /invalid release artifact bundle/);
    assert.deepEqual(readdirSync(f.first), []);
    assert.deepEqual(readdirSync(f.second), []);
  } finally { f.cleanup(); }
});


test('artifact mirror refuses an existing conflicting sidecar manifest before changing destinations', () => {
  const f = fixture();
  try {
    writeFileSync(f.first + '.forge-mirror.json', '{"schemaVersion":99}');
    assert.throws(() => mirrorArtifactBundle(options(f)), /conflicting sidecar manifest/);
    assert.deepEqual(readdirSync(f.first), []);
    assert.deepEqual(readdirSync(f.second), []);
    assert.equal(readFileSync(f.first + '.forge-mirror.json', 'utf8'), '{"schemaVersion":99}');
  } finally { f.cleanup(); }
});
