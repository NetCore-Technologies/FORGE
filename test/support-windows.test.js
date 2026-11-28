import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  checkSupportWindowsPage,
  deriveSupportStatus,
  inspectSupportRegistry,
  renderSupportWindows,
  verifyReleaseSupportRecord,
  writeSupportWindowsPage,
} from '../scripts/support-windows.js';

const currentVersion = '1.2.3';
const signer = 'A'.repeat(40);
const release = (overrides = {}) => ({
  version: '1.2.3',
  tag: 'v1.2.3',
  channel: 'stable',
  signingFingerprint: signer,
  releasedAt: '2026-01-01',
  fullSupportUntil: '2026-06-30',
  securitySupportUntil: '2026-12-31',
  supportTier: 'standard',
  releaseNotesUrl: 'https://github.com/NetCore-Technologies/FORGE/releases/tag/v1.2.3',
  supportScope: ['Critical security fixes for the published package.', 'Regression fixes for supported installation workflows.'],
  supportNotes: 'Dates are approved for this release and do not imply a default support period.',
  ...overrides,
});
const registry = (releases = [], overrides = {}) => ({
  schemaVersion: 1,
  asOfDate: '2026-11-29',
  releases,
  ...overrides,
});

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-support-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('empty support registry is valid and renders no invented support promises', () => {
  const source = registry();
  assert.deepEqual(inspectSupportRegistry(source, { currentVersion }), []);
  const rendered = renderSupportWindows(source, { currentVersion });
  assert.match(rendered, /No release support windows have been registered yet/);
  assert.match(rendered, /Support durations are not inferred/);
  assert.match(rendered, /Current package version: \`1\.2\.3\`/);
});

test('future support windows render as planned but cannot pass a release gate early', () => {
  const planned = release({
    releasedAt: '2026-12-15',
    fullSupportUntil: '2027-06-30',
    securitySupportUntil: '2027-12-31',
  });
  const source = registry([planned]);
  assert.deepEqual(inspectSupportRegistry(source, { currentVersion }), []);
  assert.equal(deriveSupportStatus(planned, source.asOfDate), 'planned');
  const report = verifyReleaseSupportRecord(source, {
    currentVersion, tag: planned.tag
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((message) => message.includes('has not been updated to the release date')));
});

test('support state changes according to the recorded full and security end dates', () => {
  const entry = release();
  assert.equal(deriveSupportStatus(entry, '2026-01-01'), 'full-support');
  assert.equal(deriveSupportStatus(entry, '2026-06-30'), 'full-support');
  assert.equal(deriveSupportStatus(entry, '2026-07-01'), 'security-only');
  assert.equal(deriveSupportStatus(entry, '2026-12-31'), 'security-only');
  assert.equal(deriveSupportStatus(entry, '2027-01-01'), 'end-of-life');
  assert.throws(() => deriveSupportStatus({
    ...entry, securitySupportUntil: '2026-06-01',
  }, '2026-07-01'), /must be monotonic/);
  assert.equal(deriveSupportStatus(release({
    releasedAt: '2026-12-01',
    fullSupportUntil: '2027-06-30',
    securitySupportUntil: '2027-12-31',
  }), '2026-11-29'), 'planned');
});

test('support registry accepts stable and prerelease channels with matching support tiers', () => {
  const stable = release();
  const beta = release({
    version: '1.3.0-beta.1',
    tag: 'v1.3.0-beta.1',
    channel: 'beta',
    supportTier: 'prerelease',
    releaseNotesUrl: 'https://github.com/NetCore-Technologies/FORGE/releases/tag/v1.3.0-beta.1',
  });
  assert.deepEqual(inspectSupportRegistry(registry([stable, beta]), { currentVersion: '1.3.0-beta.1' }), []);
});

test('support registry rejects tag, channel, signer, URL, tier and duplicate errors', () => {
  const bad = release({
    tag: 'v1.2.4',
    channel: 'beta',
    signingFingerprint: 'fingerprint',
    releaseNotesUrl: 'javascript:alert(1)',
    supportTier: 'prerelease',
  });
  const errors = inspectSupportRegistry(registry([release(), release(), bad]), { currentVersion });
  assert.ok(errors.some((message) => message.includes('duplicates version')));
  assert.ok(errors.some((message) => message.includes('exact v-prefixed package version')));
  assert.ok(errors.some((message) => message.includes('channel must match')));
  assert.ok(errors.some((message) => message.includes('exact versioned GitHub Release')));
  assert.ok(errors.some((message) => message.includes('uppercase fingerprint')));
  assert.ok(errors.some((message) => message.includes('GitHub Release')));
  assert.ok(errors.some((message) => message.includes('supportTier must match')));
});

test('support registry rejects non-monotonic and future dates and versioned support windows', () => {
  const invalid = release({
    fullSupportUntil: '2025-12-31',
    securitySupportUntil: '2025-12-01',
  });
  const futureVersion = release({ version: '1.4.0', tag: 'v1.4.0' });
  const errors = inspectSupportRegistry(registry([invalid, futureVersion]), { currentVersion });
  assert.ok(errors.some((message) => message.includes('fullSupportUntil cannot precede releasedAt')));
  assert.ok(errors.some((message) => message.includes('securitySupportUntil cannot precede fullSupportUntil')));
  assert.ok(errors.some((message) => message.includes('newer than the current package version')));
});

test('release support gate binds the exact signed tag and pinned signer', () => {
  const source = registry([release()]);
  const valid = verifyReleaseSupportRecord(source, {
    currentVersion,
    tag: 'v1.2.3',
    signerFingerprint: signer,
  });
  assert.equal(valid.ok, true, valid.errors.join(' '));
  assert.equal(valid.status, 'security-only');
  assert.equal(verifyReleaseSupportRecord(source, {
    currentVersion, tag: 'v1.2.4', signerFingerprint: signer,
  }).ok, false);
  assert.equal(verifyReleaseSupportRecord(source, {
    currentVersion, tag: 'v1.2.3', signerFingerprint: 'F'.repeat(40),
  }).ok, false);
  assert.equal(verifyReleaseSupportRecord(registry(), {
    currentVersion, tag: 'v9.9.9', signerFingerprint: signer,
  }).ok, false);
  const expired = registry([release()], { asOfDate: '2027-01-01' });
  const expiredReport = verifyReleaseSupportRecord(expired, {
    currentVersion, tag: 'v1.2.3', signerFingerprint: signer,
  });
  assert.equal(expiredReport.ok, false);
  assert.ok(expiredReport.errors.some((message) => message.includes('outside an active')));

});

test('support page writes atomically and refuses a symlink destination', () => {
  const f = fixture();
  try {
    const output = path.join(f.root, 'SUPPORT.md');
    const rendered = renderSupportWindows(registry(), { currentVersion });
    assert.equal(writeSupportWindowsPage(output, rendered), output);
    assert.equal(checkSupportWindowsPage(output, rendered).ok, true);
    assert.equal(checkSupportWindowsPage(output, rendered + '\n').ok, false);
    const outside = path.join(f.root, 'outside.md');
    writeFileSync(outside, rendered);
    const link = path.join(f.root, 'link.md');
    symlinkSync(outside, link);
    assert.throws(() => writeSupportWindowsPage(link, rendered), /non-symlink/);
  } finally {
    f.cleanup();
  }
});

test('support registry check mode and release-gate mode run from the CLI', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const script = path.join(root, 'scripts', 'support-windows.js');
  const check = spawnSync(process.execPath, [script, '--check'], {
    cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true, shell: false,
  });
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /Support windows are current: 0 release/);

  const releaseGate = spawnSync(process.execPath, [
    script, '--verify-release', '--tag', 'v1.2.3', '--signer', signer,
  ], {
    cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true, shell: false,
  });
  assert.equal(releaseGate.status, 1);
  assert.match(releaseGate.stderr, /A single approved support-window record is required/);
});
