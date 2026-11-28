import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  inspectReleaseFreezeConfiguration,
  inspectReleaseFreezeWindows,
} from '../scripts/release-freeze.js';

const SCRIPT = fileURLToPath(new URL('../scripts/release-freeze.js', import.meta.url));
const NOW = Date.parse('2026-11-28T12:00:00.000Z');
const windowEntry = (overrides = {}) => ({
  id: 'maintenance-freeze',
  start: '2026-11-28T11:00:00.000Z',
  end: '2026-11-28T13:00:00.000Z',
  reason: 'Planned security maintenance.',
  ...overrides,
});

test('release freeze windows allow an empty configuration and future or expired windows', () => {
  assert.deepEqual(inspectReleaseFreezeWindows([], { now: NOW }), {
    ok: true, frozen: false, active: [], windowCount: 0, errors: [],
  });
  const future = inspectReleaseFreezeWindows([
    windowEntry({ start: '2026-11-29T00:00:00.000Z', end: '2026-11-29T01:00:00.000Z' }),
  ], { now: NOW });
  assert.equal(future.ok, true);
  assert.equal(future.frozen, false);
  assert.deepEqual(future.active, []);

  const expired = inspectReleaseFreezeWindows([
    windowEntry({ start: '2026-11-27T00:00:00.000Z', end: '2026-11-27T01:00:00.000Z' }),
  ], { now: NOW });
  assert.equal(expired.ok, true);
  assert.equal(expired.frozen, false);
});

test('release freeze windows use an inclusive start and exclusive end boundary', () => {
  const start = Date.parse(windowEntry().start);
  const end = Date.parse(windowEntry().end);
  const atStart = inspectReleaseFreezeWindows([windowEntry()], { now: start });
  assert.equal(atStart.ok, true);
  assert.equal(atStart.frozen, true);
  assert.deepEqual(atStart.active.map((entry) => entry.id), ['maintenance-freeze']);

  const beforeEnd = inspectReleaseFreezeWindows([windowEntry()], { now: end - 1 });
  assert.equal(beforeEnd.frozen, true);
  const atEnd = inspectReleaseFreezeWindows([windowEntry()], { now: end });
  assert.equal(atEnd.ok, true);
  assert.equal(atEnd.frozen, false);
  assert.deepEqual(atEnd.active, []);
});

test('release freeze configuration fails closed on malformed JSON and invalid root values', () => {
  assert.equal(inspectReleaseFreezeConfiguration(undefined, { now: NOW }).ok, true);
  assert.equal(inspectReleaseFreezeConfiguration('', { now: NOW }).ok, true);
  const malformed = inspectReleaseFreezeConfiguration('{broken', { now: NOW });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.frozen, true);
  assert.match(malformed.errors.join(' '), /malformed JSON/);
  assert.equal(inspectReleaseFreezeConfiguration('null', { now: NOW }).frozen, true);
  assert.equal(inspectReleaseFreezeConfiguration('"window"', { now: NOW }).frozen, true);
});

test('release freeze windows reject invalid IDs, timestamps, durations, reasons and unknown fields', () => {
  const invalid = inspectReleaseFreezeWindows([
    windowEntry({ id: '../outside' }),
    windowEntry({ id: 'bad-time', start: '2026-11-28 11:00', end: '2026-11-28T13:00:00.000Z' }),
    windowEntry({ id: 'zero-duration', start: '2026-11-28T12:00:00.000Z', end: '2026-11-28T12:00:00.000Z' }),
    windowEntry({ id: 'bad-reason', reason: 'line one\nline two' }),
    { ...windowEntry({ id: 'unknown-key' }), bypass: true },
  ], { now: NOW });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.frozen, true);
  assert.match(invalid.errors.join(' '), /safe characters/);
  assert.match(invalid.errors.join(' '), /canonical UTC ISO timestamp/);
  assert.match(invalid.errors.join(' '), /must end after it starts/);
  assert.match(invalid.errors.join(' '), /plain-text reason/);
  assert.match(invalid.errors.join(' '), /unsupported field/);
});

test('release freeze windows reject duplicate IDs, overlapping intervals and excessive entries', () => {
  const duplicate = inspectReleaseFreezeWindows([
    windowEntry(),
    windowEntry({ start: '2026-11-28T14:00:00.000Z', end: '2026-11-28T15:00:00.000Z' }),
  ], { now: NOW });
  assert.ok(duplicate.errors.some((message) => message.includes('ID is duplicated')));

  const overlap = inspectReleaseFreezeWindows([
    windowEntry({ id: 'first', start: '2026-11-28T10:00:00.000Z', end: '2026-11-28T12:30:00.000Z' }),
    windowEntry({ id: 'second', start: '2026-11-28T12:00:00.000Z', end: '2026-11-28T14:00:00.000Z' }),
  ], { now: NOW });
  assert.ok(overlap.errors.some((message) => message.includes('overlap')));

  const excessive = inspectReleaseFreezeWindows(
    Array.from({ length: 65 }, (_, index) => windowEntry({
      id: 'freeze-' + index,
      start: '2027-01-01T00:00:00.000Z',
      end: '2027-01-01T01:00:00.000Z',
    })),
    { now: NOW },
  );
  assert.equal(excessive.ok, false);
  assert.ok(excessive.errors.some((message) => message.includes('64-window limit')));
});

test('release freeze evaluation rejects an invalid evaluation clock', () => {
  const report = inspectReleaseFreezeWindows([], { now: Number.NaN });
  assert.equal(report.ok, false);
  assert.equal(report.frozen, true);
  assert.ok(report.errors.some((message) => message.includes('valid Date or finite timestamp')));
});

test('release freeze configuration enforces its bounded input size', () => {
  const oversized = inspectReleaseFreezeConfiguration(' '.repeat(32 * 1024 + 1), { now: NOW });
  assert.equal(oversized.ok, false);
  assert.equal(oversized.frozen, true);
  assert.ok(oversized.errors.some((message) => message.includes('32 KiB')));
});

test('release freeze CLI blocks an active window and passes when no window is active', () => {
  const active = spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env: {
      ...process.env,
      FORGE_RELEASE_FREEZE_WINDOWS: JSON.stringify([windowEntry({
        start: new Date(Date.now() - 60_000).toISOString(),
        end: new Date(Date.now() + 60_000).toISOString(),
      })]),
    },
  });
  assert.equal(active.status, 1, active.stderr);
  assert.match(active.stderr, /formal release operations are blocked/);
  assert.match(active.stderr, /maintenance-freeze/);

  const clear = spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, FORGE_RELEASE_FREEZE_WINDOWS: '[]' },
  });
  assert.equal(clear.status, 0, clear.stderr);
  assert.match(clear.stdout, /none are active/);
});

test('release freeze CLI rejects invalid configuration without exposing its raw contents', () => {
  const badValue = 'not-json-with-private-looking-content';
  const result = spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, FORGE_RELEASE_FREEZE_WINDOWS: badValue },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /malformed JSON/);
  assert.equal(result.stderr.includes(badValue), false);
});
