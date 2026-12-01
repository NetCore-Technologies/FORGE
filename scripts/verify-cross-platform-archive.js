import {
  constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync,
} from 'node:fs';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MAX_TAR_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 30 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_PAX_BYTES = 16 * 1024;
const MAX_ENTRIES = 512;
const MAX_PATH_BYTES = 1024;
const MAX_EXPECTED_FILES = 250;
const TEXT = new TextDecoder('utf-8', { fatal: true });
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const WINDOWS_FORBIDDEN = /[<>:"|?*]/;

function decodeField(field, label) {
  const end = field.indexOf(0);
  const bytes = end === -1 ? field : field.subarray(0, end);
  try { return TEXT.decode(bytes); }
  catch { throw new Error('Archive ' + label + ' is not valid UTF-8.'); }
}

function readOctal(field, label) {
  const raw = field.toString('ascii').replace(/\0.*$/s, '').trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw new Error('Archive ' + label + ' is not a valid octal value.');
  const value = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Archive ' + label + ' exceeds the safe integer range.');
  return value;
}

function verifyHeaderChecksum(header) {
  const expected = readOctal(header.subarray(148, 156), 'header checksum');
  const copy = Buffer.from(header);
  copy.fill(0x20, 148, 156);
  let actual = 0;
  for (const byte of copy) actual += byte;
  if (actual !== expected) throw new Error('Archive header checksum mismatch.');
}

function parsePaxPath(data) {
  if (data.length > MAX_PAX_BYTES) throw new Error('Archive PAX metadata exceeds the 16 KiB limit.');
  let offset = 0;
  let selectedPath = null;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) throw new Error('Archive PAX metadata has an invalid record length.');
    const lengthText = data.subarray(offset, space).toString('ascii');
    if (!/^[1-9][0-9]*$/.test(lengthText)) throw new Error('Archive PAX metadata has an invalid record length.');
    const length = Number(lengthText);
    const end = offset + length;
    if (!Number.isSafeInteger(length) || length <= space - offset + 2 || end > data.length) {
      throw new Error('Archive PAX metadata record is truncated or has an invalid length.');
    }
    const record = data.subarray(space + 1, end);
    if (record[record.length - 1] !== 0x0a) throw new Error('Archive PAX metadata record is missing its newline.');
    const body = TEXT.decode(record.subarray(0, record.length - 1));
    const equals = body.indexOf('=');
    if (equals <= 0) throw new Error('Archive PAX metadata record has no key/value separator.');
    const key = body.slice(0, equals);
    const value = body.slice(equals + 1);
    if (key === 'path') {
      if (selectedPath !== null || !value) throw new Error('Archive PAX metadata has a duplicate or empty path override.');
      selectedPath = value;
    } else if (key === 'linkpath' || key === 'size' || key.startsWith('GNU.sparse')) {
      throw new Error('Archive uses an unsupported PAX field that changes file links, sizes or sparse layout.');
    } else if (!['mtime', 'atime', 'ctime', 'uid', 'gid', 'uname', 'gname', 'comment'].includes(key)
      && !key.startsWith('SCHILY.xattr.')) {
      throw new Error('Archive uses an unsupported PAX metadata field: ' + key + '.');
    }
    offset = end;
  }
  return selectedPath;
}

function canonicalArchivePath(rawPath, directory) {
  if (typeof rawPath !== 'string' || !rawPath || Buffer.byteLength(rawPath, 'utf8') > MAX_PATH_BYTES) {
    throw new Error('Archive contains an empty or overlong path.');
  }
  if (rawPath !== rawPath.normalize('NFC')) throw new Error('Archive path is not Unicode NFC-normalized.');
  if (rawPath.includes('\\') || rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)
    || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(rawPath)) {
    throw new Error('Archive contains an unsafe or non-portable path: ' + rawPath);
  }
  let value = rawPath;
  if (directory && value.endsWith('/')) value = value.slice(0, -1);
  else if (!directory && value.endsWith('/')) throw new Error('Archive file path has a trailing slash: ' + rawPath);
  const parts = value.split('/');
  if (parts[0] !== 'package' || parts.some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Archive path must stay beneath the package/ root: ' + rawPath);
  }
  if (parts.length === 1 && !directory) throw new Error('Archive root cannot be a regular file.');
  for (const part of parts) {
    if (Buffer.byteLength(part, 'utf8') > 255 || WINDOWS_FORBIDDEN.test(part)
      || /[. ]$/.test(part) || WINDOWS_RESERVED.test(part.split('.')[0])) {
      throw new Error('Archive path contains a Windows-incompatible filename: ' + rawPath);
    }
  }
  return value;
}

function registerPath(paths, canonical, kind) {
  const folded = canonical.toLocaleLowerCase('en-US');
  if (paths.has(folded)) throw new Error('Archive contains a duplicate or case-colliding path: ' + canonical);
  const parts = canonical.split('/');
  for (let index = 1; index < parts.length; index += 1) {
    const parent = parts.slice(0, index).join('/').toLocaleLowerCase('en-US');
    if (paths.get(parent) === 'file') throw new Error('Archive file is also used as a parent directory: ' + canonical);
  }
  if (kind === 'file') {
    for (const existing of paths.keys()) {
      if (existing.startsWith(folded + '/')) {
        throw new Error('Archive file conflicts with an existing child path: ' + canonical);
      }
    }
  }
  paths.set(folded, kind);
}

function parseTarball(tar) {
  const paths = new Map();
  const files = new Map();
  let offset = 0;
  let entries = 0;
  let zeroBlocks = 0;
  let pendingPaxPath = null;
  let pendingPax = false;
  let ended = false;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    const zero = header.every((byte) => byte === 0);
    if (zero) {
      zeroBlocks += 1;
      offset += 512;
      if (zeroBlocks === 2) { ended = true; break; }
      continue;
    }
    if (zeroBlocks !== 0) throw new Error('Archive has a non-zero header after its end marker.');
    entries += 1;
    if (entries > MAX_ENTRIES) throw new Error('Archive exceeds the 512-entry safety limit.');
    verifyHeaderChecksum(header);
    if (header.subarray(257, 262).toString('ascii') !== 'ustar') {
      throw new Error('Archive entry does not use the portable POSIX ustar header format.');
    }

    const rawName = decodeField(header.subarray(0, 100), 'member name');
    const prefix = decodeField(header.subarray(345, 500), 'member prefix');
    const headerPath = prefix ? prefix + '/' + rawName : rawName;
    const size = readOctal(header.subarray(124, 136), 'member size');
    if (size > MAX_ENTRY_BYTES) throw new Error('Archive member exceeds the 30 MiB safety limit: ' + headerPath);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    const paddedEnd = dataStart + Math.ceil(size / 512) * 512;
    if (dataEnd > tar.length || paddedEnd > tar.length) throw new Error('Archive member data is truncated: ' + headerPath);
    const data = tar.subarray(dataStart, dataEnd);
    const type = String.fromCharCode(header[156] || 48);

    if (type === 'x') {
      if (pendingPax) throw new Error('Archive contains stacked local PAX headers.');
      pendingPaxPath = parsePaxPath(data);
      pendingPax = true;
      offset = paddedEnd;
      continue;
    }
    if (type !== '0' && type !== '5') {
      throw new Error('Archive contains a link or special file type that is not portable: ' + headerPath);
    }

    const selectedPath = pendingPaxPath ?? headerPath;
    pendingPaxPath = null;
    pendingPax = false;
    const isDirectory = type === '5';
    if (isDirectory && size !== 0) throw new Error('Archive directory entry unexpectedly contains file data: ' + selectedPath);
    const canonical = canonicalArchivePath(selectedPath, isDirectory);
    registerPath(paths, canonical, isDirectory ? 'directory' : 'file');
    if (!isDirectory) {
      const relative = canonical.slice('package/'.length);
      files.set(relative, data);
    }
    offset = paddedEnd;
  }

  if (!ended) throw new Error('Archive is missing its two-block tar end marker.');
  if (pendingPax) throw new Error('Archive ends with an unused local PAX header.');
  for (let index = offset; index < tar.length; index += 1) {
    if (tar[index] !== 0) throw new Error('Archive contains non-zero data after its end marker.');
  }
  return { files, entries };
}

function normalizeExpectedFile(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('npm pack file list contains an empty path.');
  let value = raw.replace(/\\/g, '/');
  if (value.startsWith('package/')) value = value.slice('package/'.length);
  const canonical = canonicalArchivePath('package/' + value, false);
  return canonical.slice('package/'.length);
}

export function inspectCrossPlatformArchive(archive, {
  expectedName,
  expectedVersion,
  expectedFiles,
} = {}) {
  try {
    if (!Buffer.isBuffer(archive) || archive.length === 0 || archive.length > MAX_ARCHIVE_BYTES) {
      throw new Error('Package archive must be a non-empty buffer under the 250 MiB limit.');
    }
    if ((expectedName === undefined) !== (expectedVersion === undefined)) {
      throw new Error('Expected package name and version must be supplied together.');
    }
    if (expectedFiles !== undefined && (!Array.isArray(expectedFiles) || expectedFiles.length > MAX_EXPECTED_FILES)) {
      throw new Error('Expected npm pack file list must be an array of at most 250 paths.');
    }
    let tar;
    try { tar = gunzipSync(archive, { maxOutputLength: MAX_TAR_BYTES }); }
    catch (cause) { throw new Error('Package archive is not a valid bounded gzip stream: ' + cause.message); }
    const parsed = parseTarball(tar);
    const manifestBytes = parsed.files.get('package.json');
    if (!manifestBytes) throw new Error('Package archive does not contain package/package.json.');
    if (manifestBytes.length > MAX_MANIFEST_BYTES) throw new Error('Package manifest exceeds the 1 MiB safety limit.');
    let manifest;
    try { manifest = JSON.parse(TEXT.decode(manifestBytes)); }
    catch (cause) { throw new Error('Package archive manifest is not valid UTF-8 JSON: ' + cause.message); }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new Error('Package archive manifest must be a JSON object.');
    }
    if (expectedName !== undefined
      && (manifest.name !== expectedName || manifest.version !== expectedVersion)) {
      throw new Error('Package archive identity does not match the expected ' + expectedName + '@' + expectedVersion + '.');
    }

    if (expectedFiles !== undefined) {
      const expected = new Map();
      for (const raw of expectedFiles) {
        const relative = normalizeExpectedFile(raw);
        const folded = relative.toLocaleLowerCase('en-US');
        if (expected.has(folded)) throw new Error('npm pack file list contains a duplicate or case-colliding path: ' + relative);
        expected.set(folded, relative);
      }
      const actual = new Map([...parsed.files.keys()].map((name) => [name.toLocaleLowerCase('en-US'), name]));
      if (actual.size !== expected.size) throw new Error('Archive file set does not match npm pack: expected ' + expected.size + ', found ' + actual.size + '.');
      for (const [folded, name] of expected) {
        if (actual.get(folded) !== name) throw new Error('Archive file set differs from npm pack at ' + name + '.');
      }
    }
    return {
      ok: true,
      errors: [],
      files: [...parsed.files.keys()].sort(),
      entryCount: parsed.entries,
      archiveBytes: archive.length,
      expandedBytes: tar.length,
      packageName: manifest.name,
      packageVersion: manifest.version,
    };
  } catch (cause) {
    return { ok: false, errors: [cause.message], files: [] };
  }
}

function readArchiveDirectory(directory) {
  const stat = lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Archive input must be a real directory, not a symlink.');
  const names = readdirSync(directory);
  if (names.length !== 1 || !names[0].endsWith('.tgz')) {
    throw new Error('Archive input directory must contain exactly one .tgz file and no other entries.');
  }
  const file = path.join(directory, names[0]);
  const descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size === 0 || opened.size > MAX_ARCHIVE_BYTES) {
      throw new Error('Package archive must be a regular non-symlink file under the 250 MiB limit.');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
      throw new Error('Package archive changed while it was being read.');
    }
    return { name: names[0], bytes };
  } finally {
    closeSync(descriptor);
  }
}

function parsePackOutput(output) {
  const first = output.indexOf('[');
  const last = output.lastIndexOf(']');
  if (first < 0 || last < first) throw new Error('npm pack did not return its JSON file manifest.');
  const parsed = JSON.parse(output.slice(first, last + 1));
  if (!Array.isArray(parsed) || parsed.length !== 1 || !Array.isArray(parsed[0].files)) {
    throw new Error('npm pack must describe exactly one package and its file list.');
  }
  return parsed[0];
}

function run() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const directory = path.resolve(process.argv[2] || '.forge-cross-platform-archive');
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const archive = readArchiveDirectory(directory);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packed = spawnSync(npm, ['pack', '--ignore-scripts', '--dry-run', '--json', '--loglevel=error'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    shell: process.platform === 'win32',
  });
  if (packed.error) throw packed.error;
  if (packed.status !== 0) throw new Error((packed.stderr || packed.stdout || 'npm pack preflight failed').trim());
  const packlist = parsePackOutput(packed.stdout || '');
  const report = inspectCrossPlatformArchive(archive.bytes, {
    expectedName: manifest.name,
    expectedVersion: manifest.version,
    expectedFiles: packlist.files.map((item) => item.path),
  });
  if (!report.ok) {
    process.stderr.write(report.errors.join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write('Cross-platform package archive verified: ' + archive.name + ' (' + report.files.length
    + ' files; ' + report.entryCount + ' tar entries; ' + report.expandedBytes + ' expanded bytes). No files were extracted.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write('Cross-platform archive verification failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
