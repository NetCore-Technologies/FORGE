import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { compareSemanticVersions } from './verify-release-tag.js';

const MAX_REGISTRY_BYTES = 256 * 1024;
const MAX_NOTICES = 500;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const SAFE_ID = /^[a-z0-9]+(?:-[a-z0-9]+){1,11}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATES = Object.freeze(['announced', 'deprecated', 'scheduled-for-removal', 'removed']);
const REGISTRY_KEYS = new Set(['schemaVersion', 'updatedAt', 'deprecations']);
const ENTRY_KEYS = new Set([
  'id', 'title', 'component', 'status', 'introducedIn', 'announcedIn', 'announcedAt',
  'deprecatedIn', 'deprecatedAt', 'removalIn', 'removalAt', 'removedIn', 'removedAt',
  'notice', 'replacement', 'migration',
]);
const CODE = String.fromCharCode(96);

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDate(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isVersion(value) {
  return typeof value === 'string' && SEMVER.test(value);
}

function hasPlaceholder(value) {
  return /\b(?:TODO|TBD|placeholder|coming soon|lorem ipsum)\b/i.test(value);
}

function safeReplacementUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500 || /\s/.test(value)) return false;
  if (/^https:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && Boolean(url.hostname)
        && !url.username && !url.password;
    } catch {
      return false;
    }
  }
  return /^[A-Za-z0-9._/-]+$/.test(value) && !value.startsWith('/')
    && !value.split('/').some((part) => part === '.' || part === '..');
}

function nullableVersion(value) {
  return value === null || isVersion(value);
}

function nullableDate(value) {
  return value === null || isDate(value);
}

export function inspectDeprecationRegistry(registry, { currentVersion } = {}) {
  const errors = [];
  if (!isObject(registry)) return ['Deprecation registry must be a JSON object.'];
  for (const key of Object.keys(registry)) {
    if (!REGISTRY_KEYS.has(key)) errors.push('Deprecation registry has unsupported field ' + key + '.');
  }
  if (registry.schemaVersion !== 1) errors.push('Deprecation registry schemaVersion must be 1.');
  if (!isDate(registry.updatedAt)) errors.push('Deprecation registry updatedAt must be a real YYYY-MM-DD date.');
  if (!isVersion(currentVersion)) errors.push('The current package version must be valid semantic versioning.');
  if (!Array.isArray(registry.deprecations)) {
    errors.push('Deprecation registry deprecations must be an array.');
    return errors;
  }
  if (registry.deprecations.length > MAX_NOTICES) {
    errors.push('Deprecation registry exceeds the ' + MAX_NOTICES + ' notice limit.');
  }

  const seen = new Set();
  for (const [index, entry] of registry.deprecations.entries()) {
    const prefix = 'Deprecation entry ' + (index + 1) + ': ';
    if (!isObject(entry)) {
      errors.push(prefix + 'must be a JSON object.');
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!ENTRY_KEYS.has(key)) errors.push(prefix + 'unsupported field ' + key + '.');
    }
    for (const key of ENTRY_KEYS) {
      if (!Object.hasOwn(entry, key)) errors.push(prefix + 'is missing required field ' + key + '.');
    }

    if (typeof entry.id !== 'string' || !SAFE_ID.test(entry.id)) {
      errors.push(prefix + 'id must be a stable lowercase kebab-case identifier.');
    } else {
      const id = entry.id.toLowerCase();
      if (seen.has(id)) errors.push(prefix + 'duplicates notice ID ' + entry.id + '.');
      seen.add(id);
    }
    if (typeof entry.title !== 'string' || entry.title.trim().length < 8 || entry.title.trim().length > 120
      || hasPlaceholder(entry.title)) {
      errors.push(prefix + 'title must contain 8–120 meaningful characters.');
    }
    if (typeof entry.component !== 'string' || entry.component.trim().length < 3 || entry.component.trim().length > 80
      || hasPlaceholder(entry.component)) {
      errors.push(prefix + 'component must identify the affected API, command or feature.');
    }
    if (!STATES.includes(entry.status)) errors.push(prefix + 'status must be announced, deprecated, scheduled-for-removal or removed.');
    if (!isVersion(entry.introducedIn)) errors.push(prefix + 'introducedIn must be valid semantic versioning.');
    if (!isVersion(entry.announcedIn)) errors.push(prefix + 'announcedIn must be valid semantic versioning.');
    if (!isDate(entry.announcedAt)) errors.push(prefix + 'announcedAt must be a real YYYY-MM-DD date.');
    for (const key of ['deprecatedIn', 'removalIn', 'removedIn']) {
      if (!nullableVersion(entry[key])) errors.push(prefix + key + ' must be a semantic version or null.');
    }
    for (const key of ['deprecatedAt', 'removalAt', 'removedAt']) {
      if (!nullableDate(entry[key])) errors.push(prefix + key + ' must be a real date or null.');
    }
    if (typeof entry.notice !== 'string' || entry.notice.trim().length < 20
      || entry.notice.trim().length > 500 || hasPlaceholder(entry.notice)) {
      errors.push(prefix + 'notice must contain 20–500 useful characters.');
    }
    if (!isObject(entry.replacement)
      || typeof entry.replacement.label !== 'string'
      || entry.replacement.label.trim().length < 5
      || entry.replacement.label.trim().length > 160
      || hasPlaceholder(entry.replacement.label)
      || !safeReplacementUrl(entry.replacement.url)) {
      errors.push(prefix + 'replacement must include a useful label and a safe HTTPS or repository-relative URL.');
    }
    if (typeof entry.migration !== 'string' || entry.migration.trim().length < 20
      || entry.migration.trim().length > 1200 || hasPlaceholder(entry.migration)) {
      errors.push(prefix + 'migration must contain 20–1,200 characters of actionable guidance.');
    }

    const nullableLifecycleValues = [
      entry.deprecatedIn, entry.deprecatedAt, entry.removalIn,
      entry.removalAt, entry.removedIn, entry.removedAt,
    ];
    if (nullableLifecycleValues.some((value) => value === undefined)) continue;
    if (!STATES.includes(entry.status) || !isVersion(entry.introducedIn)
      || !isVersion(entry.announcedIn) || !isDate(entry.announcedAt)) continue;

    if (compareSemanticVersions(entry.announcedIn, entry.introducedIn) < 0) {
      errors.push(prefix + 'announcedIn cannot precede introducedIn.');
    }
    if (isVersion(currentVersion) && compareSemanticVersions(entry.announcedIn, currentVersion) > 0) {
      errors.push(prefix + 'announcedIn cannot be newer than the current package version.');
    }
    if (entry.deprecatedIn !== null && isVersion(entry.deprecatedIn)) {
      if (compareSemanticVersions(entry.deprecatedIn, entry.announcedIn) < 0) {
        errors.push(prefix + 'deprecatedIn cannot precede announcedIn.');
      }
      if (isVersion(currentVersion) && compareSemanticVersions(entry.deprecatedIn, currentVersion) > 0) {
        errors.push(prefix + 'deprecatedIn cannot be newer than the current package version.');
      }
    }
    if (entry.removalIn !== null && isVersion(entry.removalIn)
      && isVersion(entry.deprecatedIn) && compareSemanticVersions(entry.removalIn, entry.deprecatedIn) <= 0) {
      errors.push(prefix + 'removalIn must be newer than deprecatedIn.');
    }
    if (entry.removedIn !== null && isVersion(entry.removedIn)
      && isVersion(entry.removalIn) && compareSemanticVersions(entry.removedIn, entry.removalIn) < 0) {
      errors.push(prefix + 'removedIn cannot precede the scheduled removal version.');
    }
    if (entry.status === 'scheduled-for-removal' && isVersion(entry.removalIn)
      && isVersion(currentVersion) && compareSemanticVersions(entry.removalIn, currentVersion) <= 0) {
      errors.push(prefix + 'removalIn must be newer than the current package version.');
    }
    if (entry.status === 'scheduled-for-removal' && isDate(entry.removalAt)
      && isDate(registry.updatedAt) && entry.removalAt <= registry.updatedAt) {
      errors.push(prefix + 'removalAt must be later than the registry updatedAt date.');
    }
    if (entry.status === 'removed' && isDate(entry.removedAt)
      && isDate(registry.updatedAt) && entry.removedAt > registry.updatedAt) {
      errors.push(prefix + 'removedAt cannot be later than the registry updatedAt date.');
    }

    if (isVersion(currentVersion) && entry.removedIn !== null && isVersion(entry.removedIn)
      && compareSemanticVersions(entry.removedIn, currentVersion) > 0) {
      errors.push(prefix + 'removedIn cannot be newer than the current package version.');
    }

    if (isDate(registry.updatedAt) && isDate(entry.announcedAt)
      && entry.announcedAt > registry.updatedAt) {
      errors.push(prefix + 'announcedAt cannot be later than the registry updatedAt date.');
    }
    if (entry.deprecatedAt !== null && isDate(entry.deprecatedAt)
      && isDate(registry.updatedAt) && entry.deprecatedAt > registry.updatedAt) {
      errors.push(prefix + 'deprecatedAt cannot be later than the registry updatedAt date.');
    }
    if (entry.deprecatedAt !== null && isDate(entry.deprecatedAt) && isDate(entry.announcedAt)
      && entry.deprecatedAt < entry.announcedAt) {
      errors.push(prefix + 'deprecatedAt cannot precede announcedAt.');
    }
    if (entry.removalAt !== null && isDate(entry.removalAt) && isDate(entry.deprecatedAt)
      && entry.removalAt <= entry.deprecatedAt) {
      errors.push(prefix + 'removalAt must be later than deprecatedAt.');
    }
    if (entry.removedAt !== null && isDate(entry.removedAt) && isDate(entry.removalAt)
      && entry.removedAt < entry.removalAt) {
      errors.push(prefix + 'removedAt cannot precede removalAt.');
    }

    const lifecycle = {
      announced: entry.deprecatedIn === null && entry.deprecatedAt === null
        && entry.removalIn === null && entry.removalAt === null
        && entry.removedIn === null && entry.removedAt === null,
      deprecated: entry.deprecatedIn !== null && entry.deprecatedAt !== null
        && entry.removalIn === null && entry.removalAt === null
        && entry.removedIn === null && entry.removedAt === null,
      'scheduled-for-removal': entry.deprecatedIn !== null && entry.deprecatedAt !== null
        && entry.removalIn !== null && entry.removalAt !== null
        && entry.removedIn === null && entry.removedAt === null,
      removed: entry.deprecatedIn !== null && entry.deprecatedAt !== null
        && entry.removalIn !== null && entry.removalAt !== null
        && entry.removedIn !== null && entry.removedAt !== null,
    };
    if (Object.hasOwn(lifecycle, entry.status) && !lifecycle[entry.status]) {
      errors.push(prefix + 'lifecycle fields do not match status ' + entry.status + '.');
    }
  }
  return errors;
}

function escapeMarkdown(value) {
  return String(value).replace(/\\/g, '\\\\')
    .replace(/([\x60*_{}\[\]()#+.!|>])/g, '\\$1')
    .replace(/\s+/g, ' ').trim();
}

function renderEntry(entry) {
  const lines = [
    '### ' + escapeMarkdown(entry.title),
    '',
    '- Notice ID: ' + CODE + entry.id + CODE,
    '- Component: ' + escapeMarkdown(entry.component),
    '- Status: **' + entry.status + '**',
    '- Introduced in: ' + CODE + entry.introducedIn + CODE,
    '- Notice published in: ' + CODE + entry.announcedIn + CODE + ' (' + entry.announcedAt + ')',
  ];
  if (entry.deprecatedIn !== null) lines.push('- Deprecated in: ' + CODE + entry.deprecatedIn + CODE + ' (' + entry.deprecatedAt + ')');
  if (entry.removalIn !== null) lines.push('- Planned removal: ' + CODE + entry.removalIn + CODE + ' (' + entry.removalAt + ')');
  if (entry.removedIn !== null) lines.push('- Removed in: ' + CODE + entry.removedIn + CODE + ' (' + entry.removedAt + ')');
  lines.push('', '**Notice:** ' + escapeMarkdown(entry.notice));
  lines.push('', '**Replacement:** [' + escapeMarkdown(entry.replacement.label) + '](' + entry.replacement.url + ')');
  lines.push('', '**Migration:** ' + escapeMarkdown(entry.migration), '');
  return lines;
}

export function renderDeprecationNotices(registry, { currentVersion } = {}) {
  const errors = inspectDeprecationRegistry(registry, { currentVersion });
  if (errors.length) throw new Error('Deprecation registry is invalid: ' + errors.join(' '));
  const states = STATES.map((state) => ({
    state,
    count: registry.deprecations.filter((entry) => entry.status === state).length,
  }));
  const sorted = [...registry.deprecations].sort((left, right) => (
    compareSemanticVersions(left.announcedIn, right.announcedIn) || left.id.localeCompare(right.id)
  ));
  const lines = [
    '# Deprecation notices',
    '',
    '> This page is generated from ' + CODE + 'deprecations/registry.json' + CODE + '. Do not edit it directly.',
    '',
    '- Current package version: ' + CODE + currentVersion + CODE,
    '- Registry last updated: ' + registry.updatedAt,
    '- Registered notices: ' + registry.deprecations.length,
    '',
    '## Lifecycle summary',
    '',
    '| State | Notices |',
    '| --- | ---: |',
  ];
  for (const item of states) lines.push('| ' + item.state + ' | ' + item.count + ' |');
  lines.push('', '## Notices', '');
  if (sorted.length === 0) {
    lines.push('There are no active or historical deprecation notices registered for this package.', '');
  } else {
    for (const entry of sorted) lines.push(...renderEntry(entry));
  }
  lines.push(
    '## Lifecycle definitions',
    '',
    '- **announced** — a future deprecation has been announced; the existing behaviour is not yet deprecated.',
    '- **deprecated** — the feature remains available, but new integrations should migrate.',
    '- **scheduled-for-removal** — a removal release and effective date have been published.',
    '- **removed** — the feature has been removed; this entry remains as historical migration guidance.',
    '',
    'The registry is the source of truth. A notice is not considered announced until it is entered here, validated and published with the project documentation.',
    '',
  );
  return lines.join('\n');
}

function readRegularFile(file, maximumBytes, description) {
  const descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size > maximumBytes) {
      throw new Error(description + ' must be a regular non-symlink file under ' + maximumBytes + ' bytes.');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
      throw new Error(description + ' changed during reading.');
    }
    return bytes.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
}

function assertRealDirectory(directory) {
  const info = lstatSync(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('Deprecation registry and output paths must not contain symlinked directories.');
  }
}

function assertNoSymlinkAncestors(root, target) {
  let directory = path.dirname(target);
  while (directory !== root && directory.startsWith(root + path.sep)) {
    assertRealDirectory(directory);
    directory = path.dirname(directory);
  }
}

export function writeDeprecationNoticePage(file, content) {
  if (typeof file !== 'string' || !file.trim() || typeof content !== 'string' || !content.endsWith('\n')) {
    throw new TypeError('A destination path and newline-terminated deprecation notice page are required.');
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_OUTPUT_BYTES) {
    throw new Error('Generated deprecation notice page exceeds the 2 MiB limit.');
  }
  const target = path.resolve(file);
  const directory = path.dirname(target);
  const directoryInfo = lstatSync(directory);
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
    throw new Error('Deprecation notice destination must be inside a real directory.');
  }
  const name = path.basename(target);
  if (!/^[A-Za-z0-9._-]{1,180}$/.test(name)) throw new Error('Deprecation notice filename is unsafe.');
  let mode = 0o644;
  try {
    const existing = lstatSync(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error('Deprecation notice destination must be a regular non-symlink file.');
    }
    mode = existing.mode & 0o777;
  } catch (cause) {
    if (cause.code !== 'ENOENT') throw cause;
  }
  const temporary = path.join(directory, '.' + name + '.' + process.pid + '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, content, { mode, flag: 'wx' });
    renameSync(temporary, target);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* preserve the original write failure */ }
    throw cause;
  }
  return target;
}

export function checkDeprecationNoticePage(file, expected) {
  try {
    const current = readRegularFile(file, MAX_OUTPUT_BYTES, 'Generated deprecation notice page');
    return current === expected
      ? { ok: true, errors: [] }
      : { ok: false, errors: ['docs/DEPRECATIONS.md is stale; run npm run deprecations -- --write.'] };
  } catch (cause) {
    return { ok: false, errors: ['Cannot verify generated deprecation notice page: ' + cause.message] };
  }
}

function parseArguments(argv) {
  const values = Object.create(null);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--check' || token === '--write') {
      if (values[token] !== undefined) throw new Error('Duplicate option: ' + token);
      values[token] = true;
      continue;
    }
    if (token === '--registry' || token === '--output') {
      if (values[token] !== undefined) throw new Error('Duplicate option: ' + token);
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(token + ' requires a path.');
      values[token] = value;
      index += 1;
      continue;
    }
    throw new Error('Unknown deprecation-notice option: ' + token);
  }
  if (values['--check'] && values['--write']) throw new Error('--check and --write cannot be combined.');
  return values;
}

function resolveRepositoryPath(root, requested, fallback) {
  const target = path.resolve(root, requested || fallback);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Deprecation registry and output paths must stay inside the FORGE repository.');
  }
  assertNoSymlinkAncestors(root, target);
  return target;
}

function run() {
  const options = parseArguments(process.argv.slice(2));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const packageInfo = JSON.parse(readRegularFile(path.join(root, 'package.json'), 1024 * 1024, 'package.json'));
  const registryPath = resolveRepositoryPath(root, options['--registry'], 'deprecations/registry.json');
  const outputPath = resolveRepositoryPath(root, options['--output'], 'docs/DEPRECATIONS.md');
  const registry = JSON.parse(readRegularFile(registryPath, MAX_REGISTRY_BYTES, 'Deprecation registry'));
  const errors = inspectDeprecationRegistry(registry, { currentVersion: packageInfo.version });
  if (errors.length) throw new Error(errors.join(' '));
  const generated = renderDeprecationNotices(registry, { currentVersion: packageInfo.version });
  if (options['--check']) {
    const report = checkDeprecationNoticePage(outputPath, generated);
    if (!report.ok) {
      process.stderr.write(report.errors.join('\n') + '\n');
      process.exitCode = 1;
      return;
    }
    process.stdout.write('Deprecation notices are current: ' + registry.deprecations.length + ' notice(s).\n');
    return;
  }
  if (options['--write']) {
    writeDeprecationNoticePage(outputPath, generated);
    process.stdout.write('Generated docs/DEPRECATIONS.md from ' + registry.deprecations.length + ' validated deprecation notice(s).\n');
    return;
  }
  process.stdout.write(generated);
  process.stderr.write('Preview only: no files were modified. Use --write after review.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (cause) {
    process.stderr.write('Deprecation notice generation failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
