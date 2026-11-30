import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  insertReleaseNotes,
  inspectReleaseFragments,
  loadReleaseFragments,
  parseReleaseFragment,
  renderReleaseNotes,
} from '../scripts/release-notes.js';

function fragment(filename, type, summary, breaking = false, migration = '') {
  const lines = [
    '---',
    'type: ' + type,
    'summary: ' + summary,
    'breaking: ' + String(breaking),
  ];
  if (migration) lines.push('migration: ' + migration);
  lines.push('---', '');
  return parseReleaseFragment(filename, lines.join('\n'));
}

test('release fragment parser accepts typed metadata and optional detail paragraphs', () => {
  const parsed = parseReleaseFragment('secure-tag-verification.md', [
    '---',
    'type: Security',
    'summary: Verify tag signatures against a pinned full key fingerprint.',
    'breaking: false',
    '---',
    '',
    'Release automation refuses untrusted signing identities.',
  ].join('\n'));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.fragment.type, 'Security');
  assert.equal(parsed.fragment.breaking, false);
  assert.match(parsed.fragment.body, /untrusted signing identities/);
});

test('release fragment parser rejects missing metadata, unknown keys and placeholders', () => {
  assert.equal(parseReleaseFragment('../bad.md', '').ok, false);
  const unknown = parseReleaseFragment('unknown-key.md', [
    '---', 'type: Added', 'summary: This is a sufficiently long summary.', 'breaking: false', 'owner: team', '---',
  ].join('\n'));
  assert.ok(unknown.errors.some((message) => message.includes('Unsupported')));
  const placeholder = parseReleaseFragment('todo-item.md', [
    '---', 'type: Fixed', 'summary: TODO placeholder for future work.', 'breaking: false', '---',
  ].join('\n'));
  assert.ok(placeholder.errors.some((message) => message.includes('placeholder')));
});

test('breaking fragments require an explicit migration path and correct classification', () => {
  const noMigration = parseReleaseFragment('breaking-api.md', [
    '---', 'type: Breaking', 'summary: Remove the old synchronous plugin entry point.', 'breaking: true', '---',
  ].join('\n'));
  assert.ok(noMigration.errors.some((message) => message.includes('migration guidance')));
  const wrongType = parseReleaseFragment('breaking-api.md', [
    '---', 'type: Changed', 'summary: Remove the old synchronous plugin entry point.', 'breaking: true',
    'migration: Update plugins to use the asynchronous API entry point.',
    '---',
  ].join('\n'));
  assert.ok(wrongType.errors.some((message) => message.includes('requires type: Breaking')));
});

test('fragment loader rejects symlinked directories and individual symlinked files', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-release-fragments-'));
  try {
    const target = path.join(root, 'fragments');
    mkdirSync(target);
    writeFileSync(path.join(root, 'outside.md'), [
      '---', 'type: Added', 'summary: Add a safe release fragment loader.', 'breaking: false', '---',
    ].join('\n'));
    symlinkSync(path.join(root, 'outside.md'), path.join(target, 'linked.md'));
    const report = loadReleaseFragments(target);
    assert.ok(report.errors.some((message) => message.includes('non-symlink file')));
    const directoryLink = path.join(root, 'directory-link');
    symlinkSync(target, directoryLink, 'dir');
    assert.ok(loadReleaseFragments(directoryLink).errors.some((message) => message.includes('not a symlink')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('release notes are grouped in a stable section order and preserve migration guidance', () => {
  const fragments = [
    fragment('fix.md', 'Fixed', 'Fix a race when reading project configuration.'),
    fragment('add.md', 'Added', 'Add an auditable package verification report.'),
    fragment('break.md', 'Breaking', 'Remove the unsafe legacy policy fallback.', true, 'Migrate to the version two explicit deny-by-default policy schema.'),
    fragment('security.md', 'Security', 'Reject a release artifact when its signature is invalid.'),
  ];
  const notes = renderReleaseNotes({ version: '0.2.0', date: '2026-11-28', fragments });
  assert.ok(notes.indexOf('### Breaking Changes') < notes.indexOf('### Added'));
  assert.ok(notes.indexOf('### Added') < notes.indexOf('### Fixed'));
  assert.ok(notes.includes('Migration: Migrate to the version two explicit deny-by-default policy schema.'));
  assert.ok(notes.startsWith('## [0.2.0] - 2026-11-28'));
});

test('release notes reject invalid versions, dates, empty fragments and duplicate names', () => {
  const valid = fragment('change.md', 'Changed', 'Improve release artifact inspection output.');
  assert.throws(() => renderReleaseNotes({ version: 'v0.2', date: '2026-11-28', fragments: [valid] }), /semantic version/);
  assert.throws(() => renderReleaseNotes({ version: '0.2.0', date: '2026-02-30', fragments: [valid] }), /real YYYY-MM-DD/);
  assert.throws(() => renderReleaseNotes({ version: '0.2.0', date: '2026-11-28', fragments: [] }), /without at least one/);
  assert.ok(inspectReleaseFragments([valid, valid]).some((message) => message.includes('Duplicate')));
});

test('changelog insertion preserves history and refuses duplicate versions', () => {
  const existing = '# Changelog\n\n## [0.1.0] - Unreleased\n\n### Added\n- Existing history.\n';
  const notes = '## [0.2.0] - 2026-11-28\n\n### Added\n\n- Add release notes automation.\n';
  const updated = insertReleaseNotes(existing, '0.2.0', notes);
  assert.ok(updated.indexOf('## [0.2.0]') < updated.indexOf('## [0.1.0]'));
  assert.throws(() => insertReleaseNotes(updated, '0.2.0', notes), /already contains/);
});


test('fragment loader accepts an empty directory and validates sorted fragment files', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-release-fragment-load-'));
  try {
    const directory = path.join(root, 'unreleased');
    mkdirSync(directory);
    writeFileSync(path.join(directory, 'second-change.md'), [
      '---', 'type: Fixed', 'summary: Fix project detection on monorepos.', 'breaking: false', '---',
    ].join('\n'));
    writeFileSync(path.join(directory, 'first-change.md'), [
      '---', 'type: Added', 'summary: Add a deterministic release fragment interface.', 'breaking: false', '---',
    ].join('\n'));
    const report = loadReleaseFragments(directory);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.fragments.map((item) => item.fragment.filename), ['first-change.md', 'second-change.md']);
    const empty = loadReleaseFragments(path.join(root, 'empty'));
    assert.deepEqual(empty.fragments, []);
    assert.deepEqual(empty.errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
