import {
  constants, closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const ARCHIVE_NAME = /^[a-z0-9][a-z0-9._-]{0,180}\.tgz$/i;

export function comparePackageArchives(first, second) {
  if (!Buffer.isBuffer(first) || !Buffer.isBuffer(second)) {
    return { ok: false, firstDigest: null, secondDigest: null, error: 'Both package archives must be byte buffers.' };
  }
  if (first.length === 0 || second.length === 0
    || first.length > MAX_ARCHIVE_BYTES || second.length > MAX_ARCHIVE_BYTES) {
    return { ok: false, firstDigest: null, secondDigest: null, error: 'Package archive size is empty or exceeds the 250 MiB comparison limit.' };
  }
  const firstDigest = createHash('sha256').update(first).digest('hex');
  const secondDigest = createHash('sha256').update(second).digest('hex');
  if (first.length !== second.length || firstDigest !== secondDigest || !first.equals(second)) {
    return {
      ok: false,
      firstDigest,
      secondDigest,
      error: 'Independent npm pack runs produced different archive bytes.',
    };
  }
  return { ok: true, firstDigest, secondDigest, error: null };
}

function parsePackOutput(output) {
  const first = output.indexOf('[');
  const last = output.lastIndexOf(']');
  if (first < 0 || last < first) throw new Error('npm pack did not return a JSON archive manifest.');
  const parsed = JSON.parse(output.slice(first, last + 1));
  if (!Array.isArray(parsed) || parsed.length !== 1) {
    throw new Error('Each independent pack run must produce exactly one archive.');
  }
  return parsed[0];
}

function readArchive(directory, name) {
  if (!ARCHIVE_NAME.test(name)) throw new Error('npm pack returned an unsafe archive filename: ' + name);
  const file = path.join(directory, name);
  const descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size <= 0 || opened.size > MAX_ARCHIVE_BYTES) {
      throw new Error('Reproducibility archive must be a regular file below the 250 MiB limit: ' + name);
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size
      || after.size > MAX_ARCHIVE_BYTES) {
      throw new Error('Package archive changed during reproducibility validation: ' + name);
    }
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

export function verifyReproduciblePackage({
  root = process.cwd(),
  npm = process.platform === 'win32' ? 'npm.cmd' : 'npm',
  run = spawnSync,
  temporaryRoot = os.tmpdir(),
} = {}) {
  if (typeof root !== 'string' || !root.trim()) throw new TypeError('Package root is required.');
  if (typeof npm !== 'string' || !npm.trim()) throw new TypeError('npm executable is required.');
  if (typeof run !== 'function') throw new TypeError('Package runner must be a function.');
  if (typeof temporaryRoot !== 'string' || !temporaryRoot.trim()) throw new TypeError('Temporary directory is required.');
  const temporary = mkdtempSync(path.join(temporaryRoot, 'forge-pack-repro-'));
  const directories = [path.join(temporary, 'first'), path.join(temporary, 'second')];
  try {
    const packed = [];
    for (const directory of directories) {
      mkdirSync(directory, { mode: 0o700 });
      const result = run(npm, ['pack', '--ignore-scripts', '--no-dry-run', '--json', '--pack-destination', directory], {
        cwd: root,
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        shell: process.platform === 'win32',
      });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error((result.stderr || result.stdout || 'npm pack failed').trim());
      packed.push(parsePackOutput(result.stdout || ''));
    }
    if (packed[0].filename !== packed[1].filename) {
      throw new Error('Independent npm pack runs generated different package filenames.');
    }
    const first = readArchive(directories[0], packed[0].filename);
    const second = readArchive(directories[1], packed[1].filename);
    const comparison = comparePackageArchives(first, second);
    if (!comparison.ok) {
      throw new Error(comparison.error + ' First SHA-256: ' + comparison.firstDigest
        + '; second SHA-256: ' + comparison.secondDigest + '.');
    }
    return {
      ok: true,
      filename: packed[0].filename,
      bytes: first.length,
      sha256: comparison.firstDigest,
    };
  } finally {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
  }
}

function run() {
  try {
    const report = verifyReproduciblePackage();
    process.stdout.write('Reproducible package verified: ' + report.filename + ' · '
      + report.bytes + ' bytes · SHA-256 ' + report.sha256 + '.\n');
  } catch (cause) {
    process.stderr.write('Reproducible package verification failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
