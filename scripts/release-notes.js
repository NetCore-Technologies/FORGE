import {
  constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openNoFollowSync } from '../src/safe-fs.js';

const ALLOWED_TYPES = new Set(['Added', 'Changed', 'Fixed', 'Security', 'Removed', 'Deprecated', 'Breaking']);
const SAFE_FILENAME = /^[a-z0-9][a-z0-9-]{0,79}\.md$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const MAX_FRAGMENT_BYTES = 32 * 1024;
const MAX_FRAGMENTS = 100;
const KEY_NAMES = new Set(['type', 'summary', 'breaking', 'migration']);

function normalizeFragmentText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

export function parseReleaseFragment(filename, source) {
  const errors = [];
  if (typeof filename !== 'string' || !SAFE_FILENAME.test(filename)) {
    errors.push('Fragment filename must be a lowercase kebab-case .md filename.');
  }
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > MAX_FRAGMENT_BYTES) {
    errors.push('Fragment content must be text under 32 KiB.');
    return { ok: false, fragment: null, errors };
  }
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') {
    errors.push('Release fragment must start with a YAML-style front matter block.');
    return { ok: false, fragment: null, errors };
  }
  const close = lines.indexOf('---', 1);
  if (close === -1) {
    errors.push('Release fragment front matter is not closed.');
    return { ok: false, fragment: null, errors };
  }
  const metadata = {};
  for (const line of lines.slice(1, close)) {
    const match = line.match(/^([a-z]+):\s*(.*?)\s*$/);
    if (!match) {
      errors.push('Invalid release fragment metadata line: ' + line.slice(0, 120));
      continue;
    }
    const key = match[1];
    if (!KEY_NAMES.has(key)) {
      errors.push('Unsupported release fragment metadata key: ' + key + '.');
      continue;
    }
    if (Object.hasOwn(metadata, key)) {
      errors.push('Duplicate release fragment metadata key: ' + key + '.');
      continue;
    }
    metadata[key] = match[2];
  }
  const type = metadata.type || '';
  const summary = normalizeFragmentText(metadata.summary);
  const breaking = metadata.breaking === 'true' ? true : metadata.breaking === 'false' ? false : null;
  const migration = normalizeFragmentText(metadata.migration);
  if (!ALLOWED_TYPES.has(type)) errors.push('Release fragment type must be one of: ' + [...ALLOWED_TYPES].join(', ') + '.');
  if (!summary || summary.length < 12 || summary.length > 180) {
    errors.push('Release fragment summary must contain 12–180 characters.');
  }
  if (/\b(?:TODO|TBD|placeholder|coming soon)\b/i.test(summary)) {
    errors.push('Release fragment summary contains unfinished placeholder text.');
  }
  if (breaking === null) errors.push('Release fragment must declare breaking: true or breaking: false.');
  if (type === 'Breaking' && breaking !== true) errors.push('Breaking fragments must declare breaking: true.');
  if (breaking === true && type !== 'Breaking') errors.push('breaking: true requires type: Breaking.');
  if (breaking === true && (!migration || migration.length < 20 || migration.length > 600)) {
    errors.push('Breaking fragments must include 20–600 characters of migration guidance.');
  }
  if (breaking !== true && migration) errors.push('Migration guidance is only valid for breaking fragments.');
  const body = lines.slice(close + 1).join('\n').trim();
  if (body.length > 4000) errors.push('Release fragment body must not exceed 4,000 characters.');
  if (/\b(?:TODO|TBD|placeholder|coming soon)\b/i.test(body)) {
    errors.push('Release fragment body contains unfinished placeholder text.');
  }
  const fragment = errors.length ? null : {
    filename,
    type,
    summary,
    breaking,
    migration: breaking ? migration : null,
    body,
  };
  return { ok: errors.length === 0, fragment, errors };
}

export function inspectReleaseFragments(fragments) {
  const errors = [];
  if (!Array.isArray(fragments)) return ['Release fragments must be supplied as an array.'];
  if (fragments.length > MAX_FRAGMENTS) errors.push('Release contains more than ' + MAX_FRAGMENTS + ' fragments.');
  const seen = new Set();
  for (const result of fragments) {
    if (!result || result.ok !== true || !result.fragment) {
      errors.push(...(Array.isArray(result?.errors) ? result.errors : ['Invalid release fragment result.']));
      continue;
    }
    const key = result.fragment.filename.toLowerCase();
    if (seen.has(key)) errors.push('Duplicate release fragment filename: ' + result.fragment.filename + '.');
    seen.add(key);
  }
  return errors;
}

export function renderReleaseNotes({ version, date, fragments } = {}) {
  if (typeof version !== 'string' || !SEMVER.test(version)) throw new Error('Release notes require a valid semantic version.');
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || new Date(date + 'T00:00:00.000Z').toISOString().slice(0, 10) !== date) {
    throw new Error('Release notes date must be a real YYYY-MM-DD calendar date.');
  }
  const errors = inspectReleaseFragments(fragments);
  if (errors.length) throw new Error('Release fragments are invalid: ' + errors.join(' '));
  if (fragments.length === 0) throw new Error('Cannot generate release notes without at least one release fragment.');
  const valid = fragments.map((item) => item.fragment);
  const sections = [
    ['Breaking Changes', valid.filter((item) => item.type === 'Breaking')],
    ['Added', valid.filter((item) => item.type === 'Added')],
    ['Changed', valid.filter((item) => item.type === 'Changed')],
    ['Fixed', valid.filter((item) => item.type === 'Fixed')],
    ['Security', valid.filter((item) => item.type === 'Security')],
    ['Deprecated', valid.filter((item) => item.type === 'Deprecated')],
    ['Removed', valid.filter((item) => item.type === 'Removed')],
  ];
  const output = ['## [' + version + '] - ' + date, ''];
  for (const [heading, items] of sections) {
    if (items.length === 0) continue;
    output.push('### ' + heading, '');
    for (const item of items) {
      output.push('- ' + item.summary);
      if (item.migration) output.push('  - Migration: ' + item.migration);
      if (item.body) {
        for (const line of item.body.split(/\r?\n/)) output.push('  ' + line);
      }
    }
    output.push('');
  }
  return output.join('\n').trimEnd() + '\n';
}

export function insertReleaseNotes(changelog, version, notes) {
  if (typeof changelog !== 'string' || !/^# Changelog\s/m.test(changelog)) {
    throw new Error('docs/CHANGELOG.md must begin with a # Changelog heading.');
  }
  if (typeof version !== 'string' || !SEMVER.test(version)) throw new Error('A valid semantic version is required.');
  if (typeof notes !== 'string' || !notes.startsWith('## [' + version + '] - ')) {
    throw new Error('Generated release notes must start with the matching version heading.');
  }
  const heading = '## [' + version + ']';
  if (changelog.split(/\r?\n/).some((line) => line.trim() === heading || line.trim().startsWith(heading + ' '))) {
    throw new Error('CHANGELOG.md already contains version ' + version + '.');
  }
  const header = changelog.match(/^# Changelog\s*\r?\n/);
  if (!header) throw new Error('docs/CHANGELOG.md must have a newline after its heading.');
  const remainder = changelog.slice(header[0].length).replace(/^\s*/, '');
  return header[0] + '\n' + notes.trimEnd() + '\n\n' + remainder;
}

function readFragment(directory, filename) {
  if (!SAFE_FILENAME.test(filename)) throw new Error('Unsafe release fragment filename: ' + filename);
  const file = path.join(directory, filename);
  const descriptor = openNoFollowSync(file, { label: 'Release fragment', flags: constants.O_RDONLY });
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size > MAX_FRAGMENT_BYTES) {
      throw new Error('Release fragment must be a regular non-symlink file under 32 KiB: ' + filename);
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size
      || after.size > MAX_FRAGMENT_BYTES) {
      throw new Error('Release fragment changed during validation: ' + filename);
    }
    return bytes.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
}

export function loadReleaseFragments(directory) {
  let info;
  try { info = lstatSync(directory); }
  catch (cause) {
    if (cause.code === 'ENOENT') return { fragments: [], errors: [] };
    return { fragments: [], errors: ['Cannot inspect release fragment directory: ' + cause.message] };
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    return { fragments: [], errors: ['Release fragment directory must be a real directory, not a symlink.'] };
  }
  let names;
  try { names = readdirSync(directory); }
  catch (cause) { return { fragments: [], errors: ['Cannot read release fragment directory: ' + cause.message] }; }
  const errors = [];
  const fragments = [];
  if (names.filter((name) => name.endsWith('.md')).length > MAX_FRAGMENTS) {
    errors.push('Release fragment directory contains more than ' + MAX_FRAGMENTS + ' Markdown files.');
  }
  for (const name of names.sort()) {
    if (name === '.gitkeep') continue;
    if (!name.endsWith('.md')) {
      errors.push('Unexpected file in release fragment directory: ' + name + '.');
      continue;
    }
    try {
      fragments.push(parseReleaseFragment(name, readFragment(directory, name)));
    } catch (cause) {
      errors.push(cause.message);
    }
  }
  errors.push(...inspectReleaseFragments(fragments));
  return { fragments, errors };
}

function writeTextAtomic(file, value) {
  const directory = path.dirname(file);
  const name = path.basename(file);
  if (!/^[A-Za-z0-9._-]{1,180}$/.test(name)) throw new Error('Unsafe changelog filename.');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let fileMode = 0o644;
  try {
    const existing = lstatSync(file);
    if (existing.isSymbolicLink() || !existing.isFile()) throw new Error('Changelog destination must be a regular non-symlink file.');
    fileMode = existing.mode & 0o777;
  } catch (cause) {
    if (cause.code !== 'ENOENT') throw cause;
  }
  const temporary = path.join(directory, '.' + name + '.' + process.pid + '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, value, { mode: fileMode, flag: 'wx' });
    renameSync(temporary, file);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* preserve the original failure */ }
    throw cause;
  }
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--write' || argument === '--check') {
      if (values[argument] !== undefined) throw new Error('Duplicate option: ' + argument);
      values[argument] = true;
      continue;
    }
    if (['--version', '--date', '--directory'].includes(argument)) {
      if (values[argument] !== undefined) throw new Error('Duplicate option: ' + argument);
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(argument + ' requires a value.');
      values[argument] = value;
      index += 1;
      continue;
    }
    throw new Error('Unknown option: ' + argument);
  }
  if (values['--write'] && values['--check']) throw new Error('--write cannot be combined with --check.');
  return values;
}

function run() {
  const options = parseArguments(process.argv.slice(2));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const directory = path.resolve(root, options['--directory'] || 'changes/unreleased');
  const directoryRelative = path.relative(root, directory);
  if (directoryRelative === '..' || directoryRelative.startsWith('..' + path.sep) || path.isAbsolute(directoryRelative)) {
    throw new Error('Release fragment directory must stay inside the FORGE repository.');
  }
  const loaded = loadReleaseFragments(directory);
  if (loaded.errors.length) {
    process.stderr.write(loaded.errors.join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  if (options['--check']) {
    process.stdout.write('Release fragment integrity passed: ' + loaded.fragments.length + ' fragment(s).\n');
    return;
  }
  if (!options['--version'] || !options['--date']) {
    throw new Error('Provide --version and --date; use --write only after reviewing the preview.');
  }
  const notes = renderReleaseNotes({
    version: options['--version'],
    date: options['--date'],
    fragments: loaded.fragments,
  });
  const changelogPath = path.join(root, 'docs', 'CHANGELOG.md');
  const changelogDescriptor = openNoFollowSync(changelogPath, { label: 'Changelog', flags: constants.O_RDONLY });
  let current;
  try {
    const opened = fstatSync(changelogDescriptor);
    const currentPath = lstatSync(changelogPath);
    if (!opened.isFile() || currentPath.isSymbolicLink() || !currentPath.isFile()
      || currentPath.dev !== opened.dev || currentPath.ino !== opened.ino
      || opened.size > 2 * 1024 * 1024) {
      throw new Error('docs/CHANGELOG.md is not a bounded regular file.');
    }
    const bytes = readFileSync(changelogDescriptor);
    const after = fstatSync(changelogDescriptor);
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.size !== opened.size
      || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
      throw new Error('docs/CHANGELOG.md changed while being read.');
    }
    current = bytes.toString('utf8');
  } finally {
    closeSync(changelogDescriptor);
  }
  const updated = insertReleaseNotes(current, options['--version'], notes);
  if (options['--write']) {
    writeTextAtomic(changelogPath, updated);
    process.stdout.write('Inserted reviewed release notes for ' + options['--version'] + ' into docs/CHANGELOG.md.\n');
  } else {
    process.stdout.write(notes);
    process.stderr.write('Preview only: docs/CHANGELOG.md was not modified. Use --write after review.\n');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (cause) {
    process.stderr.write('Release notes generation failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
