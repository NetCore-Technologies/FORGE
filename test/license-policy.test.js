import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectSbomLicensePolicy, normalizeLicensePolicy } from '../scripts/check-license-policy.js';

const policy = {
  schemaVersion: 1,
  allow: ['MIT', 'Apache-2.0', 'BSD-3-Clause'],
  deny: ['GPL-3.0-only'],
  allowExceptions: ['Classpath-exception-2.0'],
  requireDeclaredLicense: true,
};

function sbom(expressions) {
  return {
    spdxVersion: 'SPDX-2.3',
    packages: expressions.map((expression, index) => ({
      name: 'package-' + index,
      versionInfo: '1.0.0',
      licenseDeclared: expression,
      licenseConcluded: 'NOASSERTION',
    })),
  };
}

test('license gate accepts explicitly allowed licenses and reports every package', () => {
  const report = inspectSbomLicensePolicy(sbom(['MIT', 'Apache-2.0', 'BSD-3-Clause']), policy);
  assert.equal(report.status, 'passed');
  assert.equal(report.summary.allowedPackages, 3);
  assert.equal(report.summary.blockedPackages, 0);
});

test('license gate applies SPDX OR and AND semantics rather than substring matching', () => {
  const report = inspectSbomLicensePolicy(sbom([
    'MIT OR GPL-3.0-only',
    'MIT AND Apache-2.0',
    'MIT AND GPL-3.0-only',
  ]), policy);
  assert.deepEqual(report.packages.map((item) => item.allowed), [true, true, false]);
  assert.equal(report.status, 'blocked');
  assert.equal(report.packages[0].selectedLicense, 'MIT');
});

test('license gate supports parentheses and explicitly approved exceptions', () => {
  const report = inspectSbomLicensePolicy(sbom([
    '(MIT OR GPL-3.0-only) AND Apache-2.0',
    'MIT WITH Classpath-exception-2.0',
    'Apache-2.0 WITH Unapproved-exception',
  ]), policy);
  assert.deepEqual(report.packages.map((item) => item.allowed), [true, true, false]);
});

test('license gate fails closed on missing, unknown, denied and malformed expressions', () => {
  const report = inspectSbomLicensePolicy(sbom([
    'NOASSERTION', 'GPL-3.0-only', 'LicenseRef-Internal', 'MIT AND', 'Unknown-1.0',
  ]), policy);
  assert.equal(report.status, 'blocked');
  assert.equal(report.summary.blockedPackages, 5);
  assert.ok(report.violations.some((item) => /no declared or concluded/.test(item.reason)));
  assert.ok(report.violations.some((item) => /explicitly denied/.test(item.reason)));
});

test('license gate validates policy schema and contradictory allow/deny lists', () => {
  assert.throws(() => normalizeLicensePolicy({ schemaVersion: 1, allow: ['MIT'], deny: ['MIT'] }), /both allow and deny/);
  assert.throws(() => normalizeLicensePolicy({ schemaVersion: 2, allow: ['MIT'] }), /version 1/);
  assert.throws(() => normalizeLicensePolicy({ ...policy, unexpected: true }), /Unsupported license policy/);
});

test('license gate refuses malformed SBOM containers and excessive package counts', () => {
  assert.equal(inspectSbomLicensePolicy({}, policy).status, 'invalid');
  const oversized = { spdxVersion: 'SPDX-2.3', packages: Array.from({ length: 10_001 }, (_, i) => ({ name: 'p' + i, licenseDeclared: 'MIT' })) };
  assert.equal(inspectSbomLicensePolicy(oversized, policy).status, 'invalid');
});

test('SPDX parser accepts nested grouping and preserves operator precedence', () => {
  const report = inspectSbomLicensePolicy(sbom([
    '(MIT OR GPL-3.0-only) AND Apache-2.0',
    'MIT AND (Apache-2.0 OR GPL-3.0-only)',
    'MIT OR (GPL-3.0-only AND Unknown-1.0)',
  ]), policy);
  assert.deepEqual(report.packages.map((item) => item.allowed), [true, true, true]);
});
