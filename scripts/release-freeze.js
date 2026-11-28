import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_CONFIGURATION_BYTES = 32 * 1024;
const MAX_WINDOWS = 64;
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ALLOWED_KEYS = new Set(['id', 'start', 'end', 'reason']);

function parseTimestamp(value, field, errors, id) {
  if (typeof value !== 'string' || !UTC_TIMESTAMP_PATTERN.test(value)) {
    errors.push('Release freeze window ' + id + ' must provide ' + field + ' as a canonical UTC ISO timestamp.');
    return null;
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) {
    errors.push('Release freeze window ' + id + ' has an invalid ' + field + ' timestamp.');
    return null;
  }
  return timestamp;
}

function normalizeNow(now, errors) {
  const timestamp = now instanceof Date ? now.getTime() : now;
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
    errors.push('The release-freeze evaluation time must be a valid Date or finite timestamp.');
    return null;
  }
  return timestamp;
}

export function inspectReleaseFreezeWindows(windows, { now = Date.now() } = {}) {
  const errors = [];
  const nowMs = normalizeNow(now, errors);
  if (!Array.isArray(windows)) {
    return {
      ok: false,
      frozen: true,
      active: [],
      windowCount: 0,
      errors: [...errors, 'Release freeze configuration must be a JSON array.'],
    };
  }
  if (windows.length > MAX_WINDOWS) {
    errors.push('Release freeze configuration exceeds the ' + MAX_WINDOWS + '-window limit.');
  }

  const parsed = [];
  const seenIds = new Set();
  for (const entry of windows.slice(0, MAX_WINDOWS)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push('Every release freeze window must be a JSON object.');
      continue;
    }

    const unknown = Object.keys(entry).filter((key) => !ALLOWED_KEYS.has(key));
    if (unknown.length) {
      errors.push('Release freeze window contains unsupported field(s): ' + unknown.join(', ') + '.');
    }

    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!ID_PATTERN.test(id)) {
      errors.push('Each release freeze window must have a lowercase ID of 1 to 64 safe characters.');
      continue;
    }
    if (seenIds.has(id)) errors.push('Release freeze window ID is duplicated: ' + id + '.');
    seenIds.add(id);

    const startMs = parseTimestamp(entry.start, 'start', errors, id);
    const endMs = parseTimestamp(entry.end, 'end', errors, id);
    if (startMs !== null && endMs !== null && endMs <= startMs) {
      errors.push('Release freeze window ' + id + ' must end after it starts.');
    }
    if (typeof entry.reason !== 'string' || !entry.reason.trim()
      || entry.reason.trim().length > 500 || /[\u0000-\u001f\u007f]/.test(entry.reason)) {
      errors.push('Release freeze window ' + id + ' must have a plain-text reason of 1 to 500 characters.');
    }
    if (startMs !== null && endMs !== null && endMs > startMs) {
      parsed.push({
        id,
        start: entry.start,
        end: entry.end,
        reason: typeof entry.reason === 'string' ? entry.reason.trim() : '',
        startMs,
        endMs,
      });
    }
  }

  const ordered = [...parsed].sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs);
  for (let index = 1; index < ordered.length; index += 1) {
    if (ordered[index].startMs < ordered[index - 1].endMs) {
      errors.push('Release freeze windows ' + ordered[index - 1].id + ' and ' + ordered[index].id + ' overlap.');
    }
  }

  const active = nowMs === null ? [] : ordered.filter((window) => (
    nowMs >= window.startMs && nowMs < window.endMs
  )).map(({ id, start, end, reason }) => ({ id, start, end, reason }));

  return {
    ok: errors.length === 0,
    frozen: errors.length > 0 || active.length > 0,
    active,
    windowCount: windows.length,
    errors,
  };
}

export function inspectReleaseFreezeConfiguration(source, options = {}) {
  if (source === undefined || source === null || source === '') {
    return inspectReleaseFreezeWindows([], options);
  }
  if (typeof source !== 'string') {
    return {
      ok: false,
      frozen: true,
      active: [],
      windowCount: 0,
      errors: ['FORGE_RELEASE_FREEZE_WINDOWS must be a JSON string.'],
    };
  }
  if (Buffer.byteLength(source, 'utf8') > MAX_CONFIGURATION_BYTES) {
    return {
      ok: false,
      frozen: true,
      active: [],
      windowCount: 0,
      errors: ['FORGE_RELEASE_FREEZE_WINDOWS exceeds the 32 KiB configuration limit.'],
    };
  }

  let windows;
  try {
    windows = JSON.parse(source);
  } catch {
    return {
      ok: false,
      frozen: true,
      active: [],
      windowCount: 0,
      errors: ['FORGE_RELEASE_FREEZE_WINDOWS contains malformed JSON.'],
    };
  }
  return inspectReleaseFreezeWindows(windows, options);
}

function run() {
  const report = inspectReleaseFreezeConfiguration(process.env.FORGE_RELEASE_FREEZE_WINDOWS || '');
  if (!report.ok) {
    process.stderr.write('Release freeze configuration rejected; release checks fail closed:\n'
      + report.errors.join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  if (report.frozen) {
    const windows = report.active.map((window) => (
      window.id + ' (' + window.start + ' to ' + window.end + '): ' + JSON.stringify(window.reason)
    ));
    process.stderr.write('Release freeze is active; formal release operations are blocked:\n'
      + windows.join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write('Release freeze check passed: ' + report.windowCount
    + ' configured window(s); none are active. No release action was performed.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (cause) {
    process.stderr.write('Release freeze check failed closed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
