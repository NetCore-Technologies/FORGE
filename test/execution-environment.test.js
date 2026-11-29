import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createVerificationEnvironment, getProjectEnvironmentAllowlist,
  normalizeEnvironmentAllowlist, redactExecutionSecrets, updateProjectEnvironmentAllowlist,
} from '../src/execution-environment.js';
import { runVerificationPlanAsync } from '../src/verify.js';

function fixture(config = null) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-env-policy-'));
  if (config !== null) {
    mkdirSync(path.join(root, '.forge'));
    writeFileSync(path.join(root, '.forge', 'config.json'), JSON.stringify(config));
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function configV2() {
  return {
    version: 2,
    project: 'environment-policy-fixture',
    verification: { profile: 'standard', resourceBudget: { maxConcurrency: 2 } },
    retention: { maxEvents: 5000 },
  };
}

test('child environment inherits only the safe baseline and explicit workspace variables', () => {
  const f = fixture(configV2());
  try {
    updateProjectEnvironmentAllowlist(f.root, ['FORGE_PUBLIC_CONFIG', 'DEPLOY_REGION']);
    const parent = {
      PATH: '/usr/bin', HOME: '/home/tester', CI: 'true',
      FORGE_PUBLIC_CONFIG: 'present', DEPLOY_REGION: 'australia-east',
      GITHUB_TOKEN: 'secret-token', DATABASE_PASSWORD: 'password-value',
      NODE_OPTIONS: '--require /tmp/untrusted.js', CUSTOM_PARENT_VALUE: 'must-not-leak',
    };
    const child = createVerificationEnvironment(f.root, parent);
    assert.equal(child.PATH, '/usr/bin');
    assert.equal(child.HOME, '/home/tester');
    assert.equal(child.CI, 'true');
    assert.equal(child.FORGE_PUBLIC_CONFIG, 'present');
    assert.equal(child.DEPLOY_REGION, 'australia-east');
    for (const name of ['GITHUB_TOKEN', 'DATABASE_PASSWORD', 'NODE_OPTIONS', 'CUSTOM_PARENT_VALUE']) {
      assert.equal(Object.hasOwn(child, name), false);
    }
    assert.equal(JSON.stringify(child).includes('secret-token'), false);
  } finally {
    f.cleanup();
  }
});

test('environment allowlists reject malformed, duplicate and execution-sensitive variable names', () => {
  for (const value of [
    null, 'PATH', ['BAD-NAME'], ['A', 'A'], ['path', 'PATH'], ['NODE_OPTIONS'],
    ['LD_PRELOAD'], ['DYLD_INSERT_LIBRARIES'], ['BASH_ENV'], ['A'.repeat(129)],
    Array.from({ length: 65 }, (_, index) => 'CUSTOM_' + index),
  ]) assert.throws(() => normalizeEnvironmentAllowlist(value));
});

test('environment policy persists atomically and stores names rather than values', () => {
  const f = fixture(configV2());
  try {
    assert.deepEqual(getProjectEnvironmentAllowlist(f.root), []);
    assert.deepEqual(updateProjectEnvironmentAllowlist(f.root, ['FORGE_TEST_FLAG']), ['FORGE_TEST_FLAG']);
    const stored = JSON.parse(readFileSync(path.join(f.root, '.forge', 'config.json'), 'utf8'));
    assert.deepEqual(stored.verification.environmentAllowlist, ['FORGE_TEST_FLAG']);
    assert.equal(JSON.stringify(stored).includes('secret'), false);
    assert.deepEqual(getProjectEnvironmentAllowlist(f.root), ['FORGE_TEST_FLAG']);
    assert.equal(lstatSync(path.join(f.root, '.forge', 'config.json')).mode & 0o777, 0o600);
  } finally { f.cleanup(); }
});

test('environment policy refuses symlinked .forge directories and writes to legacy configs', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-env-policy-link-'));
  const target = mkdtempSync(path.join(os.tmpdir(), 'forge-env-policy-target-'));
  try {
    symlinkSync(target, path.join(root, '.forge'), 'dir');
    assert.throws(() => getProjectEnvironmentAllowlist(root), /real directory/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
  const f = fixture({ version: 1, verification: { profile: 'standard' } });
  try {
    assert.deepEqual(getProjectEnvironmentAllowlist(f.root), []);
    assert.throws(() => updateProjectEnvironmentAllowlist(f.root, ['FOO']), /migrate/);
  } finally { f.cleanup(); }
});

test('diagnostic redaction also handles common bearer, token and key-value patterns', () => {
  const output = redactExecutionSecrets(
    'Authorization: Bearer abc.def.ghi\\npassword=visible-password token: "visible-token"',
    {},
  );
  assert.equal(output.includes('abc.def.ghi'), false);
  assert.equal(output.includes('visible-password'), false);
  assert.equal(output.includes('visible-token'), false);
  assert.match(output, /REDACTED/);
});

test('environment builder bounds individual values and ignores non-string and NUL values', () => {
  const f = fixture(configV2());
  try {
    const names = Array.from({ length: 64 }, (_, index) => 'CUSTOM_' + index);
    updateProjectEnvironmentAllowlist(f.root, names);
    const child = createVerificationEnvironment(f.root, {
      PATH: 'x'.repeat(9000), HOME: '/safe',
      ...Object.fromEntries(names.map((name) => [name, 'value'])),
      CUSTOM_0_NUMBER: 42, CUSTOM_1_NUL: 'bad\0value',
    });
    assert.equal(Object.hasOwn(child, 'PATH'), false);
    assert.equal(child.HOME, '/safe');
    assert.equal(child.CUSTOM_0, 'value');
    assert.equal(Object.hasOwn(child, 'CUSTOM_0_NUMBER'), false);
    assert.equal(Object.hasOwn(child, 'CUSTOM_1_NUL'), false);
  } finally { f.cleanup(); }
});

test('secret values are redacted from verification output when explicitly inherited', () => {
  const secret = 'forge-private-token-value';
  const output = redactExecutionSecrets('Deploying with ' + secret, { DEPLOY_TOKEN: secret });
  assert.equal(output, 'Deploying with [REDACTED DEPLOY_TOKEN]');
});

test('verification subprocesses receive the policy-filtered environment and redact explicit secrets', async () => {
  const f = fixture(configV2());
  try {
    updateProjectEnvironmentAllowlist(f.root, ['FORGE_VISIBLE_VALUE', 'FORGE_API_TOKEN']);
    const results = await runVerificationPlanAsync([{
      name: 'environment:inspect',
      command: process.execPath,
      args: ['-e', 'process.stdout.write(JSON.stringify({ visible: process.env.FORGE_VISIBLE_VALUE, hidden: process.env.FORGE_HIDDEN_VALUE, token: process.env.FORGE_API_TOKEN }))'],
      timeoutMs: 5000,
    }], f.root, {
      env: {
        PATH: process.env.PATH || '',
        FORGE_VISIBLE_VALUE: 'included',
        FORGE_HIDDEN_VALUE: 'not-inherited',
        FORGE_API_TOKEN: 'token-value-never-exposed',
        GITHUB_TOKEN: 'parent-secret',
      },
      capture: true,
    });
    assert.equal(results[0].status, 'passed');
    assert.equal(results[0].output.includes('included'), true);
    assert.equal(results[0].output.includes('not-inherited'), false);
    assert.equal(results[0].output.includes('token-value-never-exposed'), false);
    assert.equal(results[0].output.includes('[REDACTED FORGE_API_TOKEN]'), true);
  } finally { f.cleanup(); }
});
