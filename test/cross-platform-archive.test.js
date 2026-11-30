import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { inspectCrossPlatformArchive } from '../scripts/verify-cross-platform-archive.js';

function octal(header, offset, length, value) {
  header.write(String(value.toString(8).padStart(length - 1, '0')) + '\0', offset, 'ascii');
}

function tarEntry(name, { type = '0', data = Buffer.alloc(0) } = {}) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  octal(header, 100, 8, 0o644);
  octal(header, 108, 8, 0);
  octal(header, 116, 8, 0);
  octal(header, 124, 12, bytes.length);
  octal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  const padding = Buffer.alloc((512 - (bytes.length % 512)) % 512);
  return Buffer.concat([header, bytes, padding]);
}

function archive(entries, { endBlocks = 2 } = {}) {
  return gzipSync(Buffer.concat([
    ...entries.map((entry) => tarEntry(entry.name, entry)),
    ...Array.from({ length: endBlocks }, () => Buffer.alloc(512)),
  ]));
}

function manifest(name = '@netcore-technologies/forge', version = '0.1.0') {
  return JSON.stringify({ name, version, type: 'module' });
}

const expected = ['package.json', 'README.md'];

test('cross-platform verifier accepts a valid package archive and exact npm file list', () => {
  const input = archive([
    { name: 'package/', type: '5' },
    { name: 'package/package.json', data: manifest() },
    { name: 'package/README.md', data: '# FORGE\n' },
  ]);
  const report = inspectCrossPlatformArchive(input, {
    expectedName: '@netcore-technologies/forge',
    expectedVersion: '0.1.0',
    expectedFiles: expected,
  });
  assert.equal(report.ok, true, report.errors.join('\n'));
  assert.deepEqual(report.files, [...expected].sort());
  assert.equal(report.packageName, '@netcore-technologies/forge');
  assert.equal(report.packageVersion, '0.1.0');
  assert.equal(report.entryCount, 3);
});

test('cross-platform verifier supports bounded POSIX PAX path overrides', () => {
  const longPath = 'package/docs/' + 'a'.repeat(105) + '.md';
  const body = 'path=' + longPath + '\n';
  let length = Buffer.byteLength(body) + 2;
  let record;
  do {
    record = String(length) + ' ' + body;
    const actual = Buffer.byteLength(record);
    if (actual === length) break;
    length = actual;
  } while (true);
  const input = archive([
    { name: 'package/package.json', data: manifest() },
    { name: 'PaxHeaders/member', type: 'x', data: record },
    { name: 'short-name', data: 'docs' },
  ]);
  const report = inspectCrossPlatformArchive(input, {
    expectedName: '@netcore-technologies/forge',
    expectedVersion: '0.1.0',
    expectedFiles: ['package.json', 'docs/' + 'a'.repeat(105) + '.md'],
  });
  assert.equal(report.ok, true, report.errors.join('\n'));
});

test('cross-platform verifier rejects traversal, absolute, drive and backslash paths', () => {
  for (const name of [
    'package/../escape.txt',
    '/package/escape.txt',
    'C:/package/escape.txt',
    'package\\escape.txt',
    'package/a/../../escape.txt',
  ]) {
    const input = archive([
      { name: 'package/package.json', data: manifest() },
      { name, data: 'unsafe' },
    ]);
    const report = inspectCrossPlatformArchive(input);
    assert.equal(report.ok, false, name);
    assert.match(report.errors[0], /unsafe|beneath|portable|parent/i);
  }
});

test('cross-platform verifier rejects Windows-reserved and ambiguous filenames', () => {
  for (const name of [
    'package/CON.txt',
    'package/NUL',
    'package/report.',
    'package/trailing-space ',
    'package/colon:name',
  ]) {
    const input = archive([
      { name: 'package/package.json', data: manifest() },
      { name, data: 'unsafe' },
    ]);
    const report = inspectCrossPlatformArchive(input);
    assert.equal(report.ok, false, name);
    assert.match(report.errors[0], /Windows-incompatible/);
  }
});

test('cross-platform verifier rejects case collisions and parent file conflicts', () => {
  const duplicate = archive([
    { name: 'package/package.json', data: manifest() },
    { name: 'package/Readme.md', data: 'one' },
    { name: 'package/readme.md', data: 'two' },
  ]);
  assert.match(inspectCrossPlatformArchive(duplicate).errors[0], /case-colliding/);

  const parentConflict = archive([
    { name: 'package/package.json', data: manifest() },
    { name: 'package/assets', data: 'not a directory' },
    { name: 'package/assets/logo.svg', data: 'child' },
  ]);
  assert.match(inspectCrossPlatformArchive(parentConflict).errors[0], /parent directory/);
});

test('cross-platform verifier rejects links and special tar members', () => {
  for (const type of ['1', '2', '3', '4', '6']) {
    const input = archive([
      { name: 'package/package.json', data: manifest() },
      { name: 'package/linked', type },
    ]);
    const report = inspectCrossPlatformArchive(input);
    assert.equal(report.ok, false, type);
    assert.match(report.errors[0], /link or special file type/);
  }
});

test('cross-platform verifier rejects archive checksums, truncation and missing end markers', () => {
  const good = archive([
    { name: 'package/package.json', data: manifest() },
  ]);
  const corruptTar = gunzipSync(good);
  corruptTar[0] = 'X'.charCodeAt(0);
  assert.match(inspectCrossPlatformArchive(gzipSync(corruptTar)).errors[0], /checksum/);

  assert.match(inspectCrossPlatformArchive(archive([
    { name: 'package/package.json', data: manifest() },
  ], { endBlocks: 1 })).errors[0], /end marker/);

  assert.match(inspectCrossPlatformArchive(Buffer.from('not gzip')).errors[0], /gzip/);
});

test('cross-platform verifier compares package identity and the complete expected file set', () => {
  const input = archive([
    { name: 'package/package.json', data: manifest('@netcore-technologies/forge', '9.9.9') },
    { name: 'package/README.md', data: '# FORGE\n' },
  ]);
  const wrongVersion = inspectCrossPlatformArchive(input, {
    expectedName: '@netcore-technologies/forge',
    expectedVersion: '0.1.0',
  });
  assert.match(wrongVersion.errors[0], /identity/);

  const missingFile = inspectCrossPlatformArchive(archive([
    { name: 'package/package.json', data: manifest() },
  ]), { expectedFiles: expected });
  assert.match(missingFile.errors[0], /file set/);
});

test('cross-platform verifier rejects duplicate entries and malformed package manifests', () => {
  const duplicate = archive([
    { name: 'package/package.json', data: manifest() },
    { name: 'package/package.json', data: manifest() },
  ]);
  assert.match(inspectCrossPlatformArchive(duplicate).errors[0], /duplicate/);

  const invalidManifest = archive([
    { name: 'package/package.json', data: '{not-json' },
  ]);
  assert.match(inspectCrossPlatformArchive(invalidManifest).errors[0], /valid UTF-8 JSON/);
});
