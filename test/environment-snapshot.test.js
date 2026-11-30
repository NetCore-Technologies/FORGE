import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createEnvironmentSnapshot, sanitizeEnvironmentSnapshot,
} from '../src/environment-snapshot.js';
import {
  inferExecutionPlan, readExecutionTrace, runExecutionEngine,
} from '../src/engine/index.js';
import { serializeExecutionPlan, serializeExecutionTrace } from '../src/exports.js';

const RUNTIME = Object.freeze({
  node: '22.16.0',
  platform: 'linux',
  architecture: 'x64',
  osType: 'Linux',
  osRelease: '6.8.0-test',
  components: { v8: '12.4.254.21-node.27', openssl: '3.0.13' },
});

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-environment-snapshot-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('environment snapshot is deterministic and omits secret and personal-path values', () => {
  const first = createEnvironmentSnapshot({
    runtime: RUNTIME,
    env: {
      NODE_ENV: 'test',
      CI: 'true',
      GITHUB_TOKEN: 'ghp-never-export-this-secret',
      HOME: '/home/private-user',
      API_KEY: 'another-secret-value',
    },
  });
  const second = createEnvironmentSnapshot({
    runtime: RUNTIME,
    env: {
      API_KEY: 'rotated-secret-value',
      HOME: '/different/private-home',
      GITHUB_TOKEN: 'rotated-token',
      CI: 'true',
      NODE_ENV: 'test',
    },
  });
  assert.equal(first.fingerprint, second.fingerprint);
  assert.equal(first.variables.find((item) => item.name === 'NODE_ENV').valueSha256.length, 64);
  assert.deepEqual(first.variables.find((item) => item.name === 'GITHUB_TOKEN'), {
    name: 'GITHUB_TOKEN', present: true, redacted: true, reason: 'sensitive-name',
  });
  assert.equal(first.variables.find((item) => item.name === 'HOME').reason, 'not-allowlisted');
  assert.equal(JSON.stringify(first).includes('ghp-never-export-this-secret'), false);
  assert.equal(JSON.stringify(first).includes('/home/private-user'), false);
  assert.equal(JSON.stringify(first).includes('another-secret-value'), false);
});

test('only explicit safe settings affect the digest, independent of insertion order', () => {
  const a = createEnvironmentSnapshot({ runtime: RUNTIME, env: { CI: 'true', NODE_ENV: 'test', HOME: '/a' } });
  const b = createEnvironmentSnapshot({ runtime: RUNTIME, env: { HOME: '/b', NODE_ENV: 'test', CI: 'true' } });
  const c = createEnvironmentSnapshot({ runtime: RUNTIME, env: { CI: 'false', NODE_ENV: 'test', HOME: '/a' } });
  assert.equal(a.fingerprint, b.fingerprint);
  assert.notEqual(a.fingerprint, c.fingerprint);
});

test('snapshot bounds variable count and redacts oversized values', () => {
  const env = Object.fromEntries(Array.from({ length: 510 }, (_, index) => ['A_CUSTOM_' + index, 'value']));
  env.LANG = 'x'.repeat(5000);
  Object.assign(env, Object.fromEntries(Array.from({ length: 11 }, (_, index) => ['ZZ_CUSTOM_' + index, 'value'])));
  const snapshot = createEnvironmentSnapshot({ runtime: RUNTIME, env });
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.variables.length, 512);
  assert.equal(snapshot.variables.find((item) => item.name === 'LANG').reason, 'value-too-large');
  assert.equal(snapshot.variableCount, 522);
});

test('snapshot sanitizer validates its fingerprint and ignores extra fields', () => {
  const original = createEnvironmentSnapshot({ runtime: RUNTIME, env: { CI: 'true', API_TOKEN: 'private' } });
  const safe = sanitizeEnvironmentSnapshot(original);
  assert.deepEqual(safe, original);
  assert.equal(sanitizeEnvironmentSnapshot({ ...original, fingerprint: 'sha256:' + '0'.repeat(64) }), null);
  const withExtra = sanitizeEnvironmentSnapshot({ ...original, injectedValue: 'private' });
  assert.equal(withExtra.injectedValue, undefined);
});

test('inferred plans and portable exports include the redacted runtime fingerprint', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'snapshot-fixture',
      version: '1.0.0',
      scripts: { lint: 'node -e "process.exit(0)"', test: 'node -e "process.exit(0)"' },
    }));
    const plan = inferExecutionPlan(f.root, { profile: 'quick' });
    assert.match(plan.environmentSnapshot.fingerprint, /^sha256:[a-f0-9]{64}$/);
    const exported = JSON.parse(serializeExecutionPlan(plan));
    assert.equal(exported.environmentSnapshot.fingerprint, plan.environmentSnapshot.fingerprint);
    assert.equal(JSON.stringify(exported).includes('/home/'), false);
  } finally {
    f.cleanup();
  }
});

test('inferred plan snapshots describe the filtered child environment, not parent secrets', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'snapshot-environment-fixture',
      version: '1.0.0',
      scripts: { test: 'node -e "process.exit(0)"', lint: 'node -e "process.exit(0)"' },
    }));
    const plan = inferExecutionPlan(f.root, {
      profile: 'quick',
      env: {
        PATH: process.env.PATH || '',
        HOME: '/home/private-user',
        FORGE_PARENT_TOKEN: 'must-not-enter-child-environment',
      },
    });
    const names = plan.environmentSnapshot.variables.map((item) => item.name);
    assert.ok(names.includes('PATH'));
    assert.ok(names.includes('HOME'));
    assert.equal(names.includes('FORGE_PARENT_TOKEN'), false);
    assert.equal(JSON.stringify(plan.environmentSnapshot).includes('/home/private-user'), false);
  } finally {
    f.cleanup();
  }
});

test('execution traces and portable trace exports retain the safe environment snapshot', async () => {
  const f = fixture();
  try {
    const result = await runExecutionEngine({
      projectRoot: f.root,
      runHooks: false,
      concurrency: 1,
      steps: [{
        name: 'fixture:success',
        command: process.execPath,
        args: ['-e', 'process.exit(0)'],
        timeoutMs: 5000,
      }],
    });
    assert.equal(result.status, 'passed');
    assert.match(result.environmentFingerprint, /^sha256:[a-f0-9]{64}$/);
    const trace = readExecutionTrace(f.root, result.traceId);
    const event = trace.events.find((item) => item.type === 'engine.environment.snapshot');
    assert.ok(event);
    assert.equal(event.data.fingerprint, result.environmentFingerprint);
    const exported = JSON.parse(serializeExecutionTrace(trace));
    assert.equal(exported.environmentSnapshot.fingerprint, result.environmentFingerprint);
  } finally {
    f.cleanup();
  }
});
