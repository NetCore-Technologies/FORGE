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
import { classifyReleaseChannel, compareSemanticVersions } from './verify-release-tag.js';

const MAX_REGISTRY_BYTES = 256 * 1024;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_RELEASES = 500;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const FINGERPRINT = /^(?:[A-F0-9]{40}|[A-F0-9]{64})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIERS = new Set(['standard', 'extended', 'prerelease']);
const REGISTRY_KEYS = new Set(['schemaVersion', 'asOfDate', 'releases']);
const ENTRY_KEYS = new Set([
  'version', 'tag', 'channel', 'signingFingerprint',
  'releasedAt', 'fullSupportUntil', 'securitySupportUntil',
  'supportTier', 'releaseNotesUrl', 'supportScope', 'supportNotes',
]);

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

function normalizeFingerprint(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : '';
}

function safeReleaseNotesUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500 || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'github.com'
      && url.pathname.startsWith('/NetCore-Technologies/FORGE/releases/tag/')
      && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function deriveSupportStatus(entry, asOfDate) {
  if (!entry || !isDate(asOfDate) || !isDate(entry.releasedAt)
    || !isDate(entry.fullSupportUntil) || !isDate(entry.securitySupportUntil)) {
    throw new TypeError('Support status requires a validated release record and a real as-of date.');
  }
  if (entry.fullSupportUntil < entry.releasedAt
    || entry.securitySupportUntil < entry.fullSupportUntil) {
    throw new RangeError('Support end dates must be monotonic and cannot precede the release date.');
  }
  if (entry.releasedAt > asOfDate) return 'planned';
  if (asOfDate <= entry.fullSupportUntil) return 'full-support';
  if (asOfDate <= entry.securitySupportUntil) return 'security-only';
  return 'end-of-life';
}

export function inspectSupportRegistry(registry, { currentVersion } = {}) {
  const errors = [];
  if (!isObject(registry)) return ['Support registry must be a JSON object.'];
  for (const key of Object.keys(registry)) {
    if (!REGISTRY_KEYS.has(key)) errors.push('Support registry has unsupported field ' + key + '.');
  }
  if (registry.schemaVersion !== 1) errors.push('Support registry schemaVersion must be 1.');
  if (!isDate(registry.asOfDate)) errors.push('Support registry asOfDate must be a real YYYY-MM-DD date.');
  if (!isVersion(currentVersion)) errors.push('The current package version must be valid semantic versioning.');
  if (!Array.isArray(registry.releases)) {
    errors.push('Support registry releases must be an array.');
    return errors;
  }
  if (registry.releases.length > MAX_RELEASES) {
    errors.push('Support registry exceeds the ' + MAX_RELEASES + ' release limit.');
  }

  const seenVersions = new Set();
  const seenTags = new Set();
  for (const [index, entry] of registry.releases.entries()) {
    const prefix = 'Support record ' + (index + 1) + ': ';
    if (!isObject(entry)) {
      errors.push(prefix + 'must be a JSON object.');
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!ENTRY_KEYS.has(key)) errors.push(prefix + 'has unsupported field ' + key + '.');
    }
    for (const key of ENTRY_KEYS) {
      if (!Object.hasOwn(entry, key)) errors.push(prefix + 'is missing required field ' + key + '.');
    }

    if (!isVersion(entry.version)) errors.push(prefix + 'version must be valid semantic versioning.');
    if (typeof entry.tag !== 'string' || !/^v/.test(entry.tag)
      || !isVersion(entry.tag.slice(1)) || entry.tag.slice(1) !== entry.version) {
      errors.push(prefix + 'tag must be the exact v-prefixed package version.');
    }
    const channel = classifyReleaseChannel(entry.tag);
    if (!channel.ok || entry.channel !== channel.channel) {
      errors.push(prefix + 'channel must match the verified semantic-version tag classification.');
    }
    const signer = normalizeFingerprint(entry.signingFingerprint);
    if (!FINGERPRINT.test(signer) || entry.signingFingerprint !== signer) {
      errors.push(prefix + 'signingFingerprint must be a normalized pinned 40- or 64-character uppercase fingerprint.');
    }
    if (!isDate(entry.releasedAt)) errors.push(prefix + 'releasedAt must be a real YYYY-MM-DD date.');
    if (!isDate(entry.fullSupportUntil)) errors.push(prefix + 'fullSupportUntil must be a real YYYY-MM-DD date.');
    if (!isDate(entry.securitySupportUntil)) errors.push(prefix + 'securitySupportUntil must be a real YYYY-MM-DD date.');
    if (!TIERS.has(entry.supportTier)) errors.push(prefix + 'supportTier must be standard, extended or prerelease.');
    if (channel.ok && ((channel.channel === 'stable' && !['standard', 'extended'].includes(entry.supportTier))
      || (channel.channel !== 'stable' && entry.supportTier !== 'prerelease'))) {
      errors.push(prefix + 'supportTier must match the stable or prerelease release channel.');
    }
    if (!safeReleaseNotesUrl(entry.releaseNotesUrl)
      || entry.releaseNotesUrl !== 'https://github.com/NetCore-Technologies/FORGE/releases/tag/' + entry.tag) {
      errors.push(prefix + 'releaseNotesUrl must point to this exact versioned GitHub Release.');
    }
    if (!Array.isArray(entry.supportScope) || entry.supportScope.length < 2 || entry.supportScope.length > 20
      || entry.supportScope.some((item) => typeof item !== 'string'
        || item.trim().length < 10 || item.trim().length > 200 || hasPlaceholder(item))) {
      errors.push(prefix + 'supportScope must contain 2–20 meaningful support commitments.');
    }
    if (typeof entry.supportNotes !== 'string' || entry.supportNotes.trim().length < 10
      || entry.supportNotes.trim().length > 500 || hasPlaceholder(entry.supportNotes)) {
      errors.push(prefix + 'supportNotes must contain 10–500 meaningful characters.');
    }

    if (typeof entry.version === 'string' && isVersion(entry.version)) {
      if (seenVersions.has(entry.version)) errors.push(prefix + 'duplicates version ' + entry.version + '.');
      seenVersions.add(entry.version);
      if (isVersion(currentVersion) && compareVersion(entry.version, currentVersion) > 0) {
        errors.push(prefix + 'version cannot be newer than the current package version.');
      }
    }
    if (typeof entry.tag === 'string' && /^v/.test(entry.tag)) {
      if (seenTags.has(entry.tag)) errors.push(prefix + 'duplicates tag ' + entry.tag + '.');
      seenTags.add(entry.tag);
    }

    if (!isDate(registry.asOfDate) || !isDate(entry.releasedAt)
      || !isDate(entry.fullSupportUntil) || !isDate(entry.securitySupportUntil)) continue;
    if (entry.fullSupportUntil < entry.releasedAt) {
      errors.push(prefix + 'fullSupportUntil cannot precede releasedAt.');
    }
    if (entry.securitySupportUntil < entry.fullSupportUntil) {
      errors.push(prefix + 'securitySupportUntil cannot precede fullSupportUntil.');
    }
  }
  return errors;
}

function compareVersion(left, right) {
  return compareSemanticVersions(left, right);
}

export function verifyReleaseSupportRecord(registry, {
  currentVersion,
  tag,
  signerFingerprint,
} = {}) {
  const errors = inspectSupportRegistry(registry, { currentVersion });
  if (errors.length) return { ok: false, entry: null, status: null, errors };
  const matches = registry.releases.filter((item) => item.tag === tag);
  if (matches.length !== 1) {
    return {
      ok: false,
      entry: null,
      status: null,
      errors: ['A single approved support-window record is required for release tag ' + String(tag) + '.'],
    };
  }
  const entry = matches[0];
  const signer = normalizeFingerprint(signerFingerprint);
  if (!FINGERPRINT.test(signer) || entry.signingFingerprint !== signer) {
    errors.push('Support-window signing fingerprint does not match the verified release signer.');
  }
  if (entry.releasedAt > registry.asOfDate) {
    errors.push('Support-window metadata has not been updated to the release date.');
  }
  const status = errors.length ? null : deriveSupportStatus(entry, registry.asOfDate);
  if (status === 'planned' || status === 'end-of-life') {
    errors.push('Release cannot be published outside an active full-support or security-only window.');
  }
  return {
    ok: errors.length === 0,
    entry,
    status: errors.length ? null : status,
    errors,
  };
}

function escapeMarkdown(value) {
  return String(value).replace(/\\/g, '\\\\')
    .replace(/([\x60*_{}\[\]()#+.!|>])/g, '\\$1')
    .replace(/\s+/g, ' ').trim();
}

export function renderSupportWindows(registry, { currentVersion } = {}) {
  const errors = inspectSupportRegistry(registry, { currentVersion });
  if (errors.length) throw new Error('Support registry is invalid: ' + errors.join(' '));
  const ordered = [...registry.releases].sort((left, right) => compareVersion(right.version, left.version));
  const states = ['planned', 'full-support', 'security-only', 'end-of-life'];
  const counts = states.map((state) => ({
    state,
    count: ordered.filter((entry) => deriveSupportStatus(entry, registry.asOfDate) === state).length,
  }));
  const code = String.fromCharCode(96);
  const lines = [
    '# Release support windows',
    '',
    '> Generated from ' + code + 'support/registry.json' + code + '. Edit the registry, not this page.',
    '',
    '- Current package version: ' + code + currentVersion + code,
    '- Status calculated as of: ' + registry.asOfDate,
    '- Releases with registered support metadata: ' + ordered.length,
    '',
    '## Support status summary',
    '',
    '| Status | Releases |',
    '| --- | ---: |',
  ];
  for (const item of counts) lines.push('| ' + item.state + ' | ' + item.count + ' |');
  lines.push('', '## Release windows', '');
  if (ordered.length === 0) {
    lines.push('No release support windows have been registered yet. Support durations are not inferred; each published release requires explicit approved dates.', '');
  } else {
    for (const entry of ordered) {
      lines.push(
        '### ' + code + entry.version + code + ' — ' + escapeMarkdown(entry.supportTier),
        '',
        '- Tag: ' + code + entry.tag + code,
        '- Channel: ' + escapeMarkdown(entry.channel),
        '- Release date: ' + entry.releasedAt,
        '- Support state: **' + deriveSupportStatus(entry, registry.asOfDate) + '**',
        '- Full maintenance support until: ' + entry.fullSupportUntil,
        '- Security support until: ' + entry.securitySupportUntil,
        '- Release notes: ' + entry.releaseNotesUrl,
        '',
        '**Covered scope**',
        '',
      );
      for (const scope of entry.supportScope) lines.push('- ' + escapeMarkdown(scope));
      lines.push('', '**Policy notes:** ' + escapeMarkdown(entry.supportNotes), '');
    }
  }
  lines.push(
    '## Status definitions',
    '',
    '- **planned** — the release date is later than the as-of date; this status is only used for planning displays and cannot satisfy a tag-triggered release gate.',
    '- **full-support** — full maintenance and security commitments are within the recorded window.',
    '- **security-only** — the full-maintenance window has ended, but the security-fix window remains active.',
    '- **end-of-life** — both recorded windows have expired. No further maintenance or security fixes are promised.',
    '',
    'The project does not assume a fixed support duration. Each release record must contain explicit approved dates and match the verified signed tag identity and pinned release signer before publication.',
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
    throw new Error('Support registry and output paths must not contain symlinked directories.');
  }
}

function assertNoSymlinkAncestors(root, target) {
  let directory = path.dirname(target);
  while (directory !== root && directory.startsWith(root + path.sep)) {
    assertRealDirectory(directory);
    directory = path.dirname(directory);
  }
}

export function writeSupportWindowsPage(file, content) {
  if (typeof file !== 'string' || !file.trim() || typeof content !== 'string' || !content.endsWith('\n')) {
    throw new TypeError('A destination path and newline-terminated support page are required.');
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_OUTPUT_BYTES) {
    throw new Error('Generated support page exceeds the 2 MiB limit.');
  }
  const target = path.resolve(file);
  const directory = path.dirname(target);
  const directoryInfo = lstatSync(directory);
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
    throw new Error('Support page destination must be inside a real directory.');
  }
  const name = path.basename(target);
  if (!/^[A-Za-z0-9._-]{1,180}$/.test(name)) throw new Error('Support page filename is unsafe.');
  let mode = 0o644;
  try {
    const existing = lstatSync(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error('Support page destination must be a regular non-symlink file.');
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
    try { unlinkSync(temporary); } catch { /* preserve the original failure */ }
    throw cause;
  }
  return target;
}

export function checkSupportWindowsPage(file, expected) {
  try {
    const current = readRegularFile(file, MAX_OUTPUT_BYTES, 'Generated support page');
    return current === expected
      ? { ok: true, errors: [] }
      : { ok: false, errors: ['docs/SUPPORT.md is stale; run npm run support:windows -- --write.'] };
  } catch (cause) {
    return { ok: false, errors: ['Cannot verify generated support page: ' + cause.message] };
  }
}

function parseArguments(argv) {
  const values = Object.create(null);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (['--check', '--write', '--verify-release'].includes(token)) {
      if (values[token] !== undefined) throw new Error('Duplicate option: ' + token);
      values[token] = true;
      continue;
    }
    if (['--registry', '--output', '--tag', '--signer'].includes(token)) {
      if (values[token] !== undefined) throw new Error('Duplicate option: ' + token);
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(token + ' requires a value.');
      values[token] = value;
      index += 1;
      continue;
    }
    throw new Error('Unknown support-window option: ' + token);
  }
  if (values['--check'] && values['--write']) throw new Error('--check and --write cannot be combined.');
  if (values['--verify-release'] && (values['--check'] || values['--write'])) {
    throw new Error('--verify-release cannot be combined with page generation options.');
  }
  return values;
}

function resolveRepositoryPath(root, requested, fallback) {
  const target = path.resolve(root, requested || fallback);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Support registry and output paths must stay inside the FORGE repository.');
  }
  assertNoSymlinkAncestors(root, target);
  return target;
}

function run() {
  const options = parseArguments(process.argv.slice(2));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const packageInfo = JSON.parse(readRegularFile(path.join(root, 'package.json'), 1024 * 1024, 'package.json'));
  const registryPath = resolveRepositoryPath(root, options['--registry'], 'support/registry.json');
  const outputPath = resolveRepositoryPath(root, options['--output'], 'docs/SUPPORT.md');
  const registry = JSON.parse(readRegularFile(registryPath, MAX_REGISTRY_BYTES, 'Support registry'));
  const errors = inspectSupportRegistry(registry, { currentVersion: packageInfo.version });
  if (errors.length) throw new Error(errors.join(' '));

  if (options['--verify-release']) {
    const report = verifyReleaseSupportRecord(registry, {
      currentVersion: packageInfo.version,
      tag: options['--tag'],
      signerFingerprint: options['--signer'],
    });
    if (!report.ok) throw new Error(report.errors.join(' '));
    process.stdout.write('Support window verified for ' + report.entry.tag
      + ' · ' + report.status + ' · full support through ' + report.entry.fullSupportUntil
      + ' · security support through ' + report.entry.securitySupportUntil + '.\n');
    return;
  }

  const generated = renderSupportWindows(registry, { currentVersion: packageInfo.version });
  if (options['--check']) {
    const report = checkSupportWindowsPage(outputPath, generated);
    if (!report.ok) {
      process.stderr.write(report.errors.join('\n') + '\n');
      process.exitCode = 1;
      return;
    }
    process.stdout.write('Support windows are current: ' + registry.releases.length + ' release(s).\n');
    return;
  }
  if (options['--write']) {
    writeSupportWindowsPage(outputPath, generated);
    process.stdout.write('Generated docs/SUPPORT.md from ' + registry.releases.length + ' support window(s).\n');
    return;
  }
  process.stdout.write(generated);
  process.stderr.write('Preview only: no files were modified. Use --write after review.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (cause) {
    process.stderr.write('Support-window verification failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
