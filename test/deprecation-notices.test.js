import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  checkDeprecationNoticePage,
  inspectDeprecationRegistry,
  renderDeprecationNotices,
  writeDeprecationNoticePage,
} from '../scripts/deprecation-notices.js';

const currentVersion = '0.4.0';
const baseEntry = (overrides = {}) => ({
  id: 'legacy-policy-schema',
  title: 'Legacy policy configuration schema',
  component: 'Configuration file format',
  status: 'deprecated',
  introducedIn: '0.1.0',
  announcedIn: '0.2.0',
  announcedAt: '2026-01-10',
  deprecatedIn: '0.3.0',
  deprecatedAt: '2026-02-01',
  removalIn: null,
  removalAt: null,
  removedIn: null,
  removedAt: null,
  notice: 'The legacy policy document format is deprecated and new projects must use schema version two.',
  replacement: {
    label: 'Version two policy format',
    url: 'CLI.md',
  },
  migration: 'Run forge config migrate, review the generated schema version two file, then verify it before deployment.',
  ...overrides,
});
const registry = (deprecations = [], overrides = {}) => ({
  schemaVersion: 1,
  updatedAt: '2026-11-29',
  deprecations,
  ...overrides,
});

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-deprecations-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('empty registry is valid and renders a deterministic truthful notice page', () => {
  const source = registry();
  assert.deepEqual(inspectDeprecationRegistry(source, { currentVersion }), []);
  const first = renderDeprecationNotices(source, { currentVersion });
  const second = renderDeprecationNotices(source, { currentVersion });
  assert.equal(first, second);
  assert.match(first, /There are no active or historical deprecation notices registered/);
  assert.ok(first.includes('0.4.0'));
  assert.match(first, /deprecations\/registry\.json/);
});

test('registry accepts every valid deprecation lifecycle state', () => {
  const announced = baseEntry({
    id: 'announced-feature',
    status: 'announced',
    deprecatedIn: null,
    deprecatedAt: null,
  });
  const scheduled = baseEntry({
    id: 'scheduled-feature',
    status: 'scheduled-for-removal',
    deprecatedIn: '0.3.0',
    deprecatedAt: '2026-02-01',
    removalIn: '0.5.0',
    removalAt: '2027-01-01',
  });
  const removed = baseEntry({
    id: 'removed-feature',
    status: 'removed',
    deprecatedIn: '0.2.0',
    deprecatedAt: '2026-01-01',
    removalIn: '0.3.0',
    removalAt: '2026-02-01',
    removedIn: '0.4.0',
    removedAt: '2026-11-01',
  });
  assert.deepEqual(inspectDeprecationRegistry(registry([announced, baseEntry(), scheduled, removed]), {
    currentVersion,
  }), []);
});

test('registry rejects invalid lifecycle transitions, semantic version order and dates', () => {
  const future = baseEntry({ deprecatedIn: '0.5.0' });
  const badRemoval = baseEntry({
    status: 'scheduled-for-removal',
    removalIn: '0.2.0',
    removalAt: '2026-03-01',
  });
  const badDates = baseEntry({
    deprecatedAt: '2025-12-01',
    removalIn: '0.4.0',
    removalAt: '2025-11-01',
    status: 'scheduled-for-removal',
  });
  const errors = inspectDeprecationRegistry(registry([future, badRemoval, badDates]), { currentVersion });
  assert.ok(errors.some((message) => message.includes('newer than the current package version')));
  assert.ok(errors.some((message) => message.includes('removalIn must be newer than deprecatedIn')));
  assert.ok(errors.some((message) => message.includes('removalAt must be later than deprecatedAt')));
  const missedRemoval = baseEntry({
    status: 'scheduled-for-removal',
    removalIn: '0.4.0',
    removalAt: '2026-11-01',
  });
  assert.ok(inspectDeprecationRegistry(registry([missedRemoval]), { currentVersion })
    .some((message) => message.includes('removalIn must be newer than the current package version')));
});

test('registry rejects duplicates, unknown metadata, unsafe links and placeholder text', () => {
  const first = baseEntry();
  const duplicate = baseEntry({ id: first.id, replacement: { label: 'Unsafe link', url: 'javascript:alert(1)' } });
  const badShape = { ...baseEntry(), extra: 'not allowed' };
  const errors = inspectDeprecationRegistry(registry([first, duplicate, badShape]), { currentVersion });
  assert.ok(errors.some((message) => message.includes('duplicates notice ID')));
  assert.ok(errors.some((message) => message.includes('safe HTTPS or repository-relative URL')));
  assert.ok(errors.some((message) => message.includes('unsupported field extra')));
  const placeholder = baseEntry({ notice: 'TODO: this placeholder notice is still coming soon.' });
  assert.ok(inspectDeprecationRegistry(registry([placeholder]), { currentVersion })
    .some((message) => message.includes('notice must contain')));
});

test('notice rendering includes replacement and migration information in lifecycle order', () => {
  const old = baseEntry({ id: 'old-feature', announcedIn: '0.2.0' });
  const newer = baseEntry({
    id: 'newer-feature',
    title: 'Scheduled legacy integration',
    status: 'scheduled-for-removal',
    announcedIn: '0.3.0',
    deprecatedIn: '0.3.0',
    deprecatedAt: '2026-08-01',
    removalIn: '0.5.0',
    removalAt: '2027-01-01',
  });
  const rendered = renderDeprecationNotices(registry([newer, old]), { currentVersion });
  assert.ok(rendered.indexOf('Legacy policy configuration schema') < rendered.indexOf('Scheduled legacy integration'));
  assert.match(rendered, /Version two policy format/);
  assert.match(rendered, /Run forge config migrate/);
  assert.match(rendered, /scheduled-for-removal/);
});

test('deprecation notice page writes atomically and rejects symlink destinations', () => {
  const f = fixture();
  try {
    const output = path.join(f.root, 'DEPRECATIONS.md');
    const content = '# Deprecations\n';
    assert.equal(writeDeprecationNoticePage(output, content), output);
    assert.equal(readFileSync(output, 'utf8'), content);
    assert.equal(checkDeprecationNoticePage(output, content).ok, true);
    assert.equal(checkDeprecationNoticePage(output, '# Changed\n').ok, false);
    const outside = path.join(f.root, 'outside.md');
    writeFileSync(outside, content);
    const link = path.join(f.root, 'linked.md');
    symlinkSync(outside, link);
    assert.throws(() => writeDeprecationNoticePage(link, '# Unsafe\n'), /non-symlink/);
  } finally {
    f.cleanup();
  }
});

test('deprecation command check mode verifies the checked-in generated page', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const script = path.join(root, 'scripts', 'deprecation-notices.js');
  const result = spawnSync(process.execPath, [script, '--check'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Deprecation notices are current: 0 notice/);
});

test('deprecation CLI rejects conflicting, unknown and out-of-repository path options', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const script = path.join(root, 'scripts', 'deprecation-notices.js');
  const conflicting = spawnSync(process.execPath, [script, '--check', '--write'], {
    cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true, shell: false,
  });
  assert.equal(conflicting.status, 1);
  assert.match(conflicting.stderr, /cannot be combined/);
  const traversal = spawnSync(process.execPath, [script, '--check', '--registry', '../outside.json'], {
    cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true, shell: false,
  });
  assert.equal(traversal.status, 1);
  assert.match(traversal.stderr, /must stay inside the FORGE repository/);
});
