import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { applyVerificationManifest } from '../src/engine/manifest.js';
import { selectVerificationSteps } from '../src/verification-manifest.js';
import { runVerificationPlanAsync } from '../src/verify.js';

function workspace() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-verification-manifest-'));
  mkdirSync(path.join(root, '.forge'));
  return {
    root,
    write(value) {
      writeFileSync(
        path.join(root, '.forge', 'verification-manifest.json'),
        JSON.stringify(value),
        { mode: 0o600 },
      );
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const discovered = [
  { name: 'node:lint', adapter: 'node', command: 'npm', args: ['run', 'lint'], shell: false },
  { name: 'node:test', adapter: 'node', command: 'npm', args: ['test'], shell: false },
  { name: 'node:build', adapter: 'node', command: 'npm', args: ['run', 'build'], shell: false },
];

function fakeSpawn(exitCodes, calls) {
  return (command) => {
    calls.push(command);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    setImmediate(() => child.emit('close', exitCodes[command] ?? 0, null));
    return child;
  };
}

function executionStep(name, command, extra = {}) {
  return {
    name,
    command,
    args: [],
    shell: false,
    timeoutMs: 1000,
    ...extra,
  };
}

test('manifest selects discovered checks and preserves adapter-owned commands', () => {
  const fixture = workspace();
  try {
    fixture.write({
      schemaVersion: 1,
      checks: [
        { name: 'node:test', dependsOn: ['node:lint'] },
        { name: 'node:lint' },
      ],
    });
    const result = applyVerificationManifest(fixture.root, discovered);
    assert.equal(result.applied, true);
    assert.equal(result.path, '.forge/verification-manifest.json');
    assert.deepEqual(result.steps.map((step) => step.name), ['node:test', 'node:lint']);
    assert.deepEqual(result.steps[0].args, ['test']);
    assert.equal(result.steps[0].command, 'npm');
  } finally {
    fixture.cleanup();
  }
});

test('manifest retains existing filesystem conditions and uses runWhen for result branching', () => {
  const fixture = workspace();
  try {
    const inputs = [
      { ...discovered[0], enabled: false, condition: { exists: 'src' } },
      discovered[1],
    ];
    fixture.write({
      schemaVersion: 1,
      checks: [
        { name: 'node:lint' },
        { name: 'node:test', dependsOn: ['node:lint'], runWhen: { check: 'node:lint', status: 'passed' } },
      ],
    });
    const result = applyVerificationManifest(fixture.root, inputs);
    assert.deepEqual(result.steps[0].condition, { exists: 'src' });
    assert.deepEqual(result.steps[1].runWhen, { check: 'node:lint', status: 'passed' });
    assert.equal(result.steps[1].condition, undefined);
  } finally {
    fixture.cleanup();
  }
});

test('manifest rejects commands, unknown checks, disabled dependencies and cycles', () => {
  const fixture = workspace();
  try {
    fixture.write({
      schemaVersion: 1,
      checks: [{ name: 'node:lint', command: 'sh', args: ['-c', 'touch compromised'] }],
    });
    assert.throws(() => applyVerificationManifest(fixture.root, discovered), /only supported fields/);
    fixture.write({ schemaVersion: 1, checks: [{ name: 'node:missing' }] });
    assert.throws(() => applyVerificationManifest(fixture.root, discovered), /unavailable adapter check/);
    fixture.write({
      schemaVersion: 1,
      checks: [
        { name: 'node:lint', enabled: false },
        { name: 'node:test', dependsOn: ['node:lint'] },
      ],
    });
    assert.throws(() => applyVerificationManifest(fixture.root, discovered), /disabled or undeclared/);
    fixture.write({
      schemaVersion: 1,
      checks: [
        { name: 'node:lint', dependsOn: ['node:test'] },
        { name: 'node:test', dependsOn: ['node:lint'] },
      ],
    });
    assert.throws(() => applyVerificationManifest(fixture.root, discovered), /dependency cycle/);
  } finally {
    fixture.cleanup();
  }
});

test('manifest file symlinks are rejected before parsing', () => {
  const fixture = workspace();
  try {
    const outside = path.join(fixture.root, 'outside.json');
    writeFileSync(outside, JSON.stringify({ schemaVersion: 1, checks: [{ name: 'node:lint' }] }));
    const target = path.join(fixture.root, '.forge', 'verification-manifest.json');
    symlinkSync(outside, target);
    assert.throws(() => applyVerificationManifest(fixture.root, discovered), /regular file, not a symbolic link/);
  } finally {
    fixture.cleanup();
  }
});

test('targeted selection includes every prerequisite in manifest order', () => {
  const steps = [
    executionStep('publish', 'publish', { dependsOn: ['test'] }),
    executionStep('lint', 'lint'),
    executionStep('test', 'test', { dependsOn: ['lint'] }),
    executionStep('docs', 'docs'),
  ];
  const selected = selectVerificationSteps(steps, ['publish']);
  assert.deepEqual(selected.map((step) => step.name), ['publish', 'lint', 'test']);
  assert.throws(() => selectVerificationSteps(steps, ['missing']), /unavailable/);
});

test('dependent checks wait for prerequisites and skip on a failed prerequisite by default', async () => {
  const calls = [];
  const steps = [
    executionStep('tests', 'tests', { dependsOn: ['lint'] }),
    executionStep('lint', 'lint'),
  ];
  const results = await runVerificationPlanAsync(steps, process.cwd(), {
    spawn: fakeSpawn({ lint: 1 }, calls),
    concurrency: 2,
  });
  assert.deepEqual(calls, ['lint']);
  assert.deepEqual(results.map((item) => item.status), ['skipped', 'failed']);
  assert.match(results[0].error, /lint/);
});

test('runWhen executes a remediation branch after the named dependency fails', async () => {
  const calls = [];
  const steps = [
    executionStep('remediate', 'remediate', {
      dependsOn: ['lint'],
      runWhen: { check: 'lint', status: 'failed' },
    }),
    executionStep('lint', 'lint'),
  ];
  const results = await runVerificationPlanAsync(steps, process.cwd(), {
    spawn: fakeSpawn({ lint: 1, remediate: 0 }, calls),
    concurrency: 2,
  });
  assert.deepEqual(calls, ['lint', 'remediate']);
  assert.deepEqual(results.map((item) => item.status), ['passed', 'failed']);
});

test('runWhen does not bypass unrelated failed prerequisites', async () => {
  const calls = [];
  const steps = [
    executionStep('remediate', 'remediate', {
      dependsOn: ['lint', 'docs'],
      runWhen: { check: 'lint', status: 'failed' },
    }),
    executionStep('lint', 'lint'),
    executionStep('docs', 'docs'),
  ];
  const results = await runVerificationPlanAsync(steps, process.cwd(), {
    spawn: fakeSpawn({ lint: 1, docs: 1, remediate: 0 }, calls),
    concurrency: 3,
  });
  assert.deepEqual(calls.sort(), ['docs', 'lint']);
  assert.equal(results[0].status, 'skipped');
  assert.match(results[0].error, /docs/);
});

test('runWhen can deliberately handle failure despite the global fail-fast option', async () => {
  const calls = [];
  const steps = [
    executionStep('fallback', 'fallback', {
      dependsOn: ['lint'],
      runWhen: { check: 'lint', status: 'failed' },
    }),
    executionStep('lint', 'lint'),
  ];
  const results = await runVerificationPlanAsync(steps, process.cwd(), {
    spawn: fakeSpawn({ lint: 1, fallback: 0 }, calls),
    concurrency: 2,
    failFast: true,
  });
  assert.deepEqual(calls, ['lint', 'fallback']);
  assert.equal(results[0].status, 'passed');
});

test('runWhen skips when its expected terminal result does not match', async () => {
  const calls = [];
  const steps = [
    executionStep('fallback', 'fallback', {
      dependsOn: ['lint'],
      runWhen: { check: 'lint', status: 'failed' },
    }),
    executionStep('lint', 'lint'),
  ];
  const results = await runVerificationPlanAsync(steps, process.cwd(), {
    spawn: fakeSpawn({ lint: 0, fallback: 0 }, calls),
    concurrency: 2,
  });
  assert.deepEqual(calls, ['lint']);
  assert.equal(results[0].status, 'skipped');
  assert.match(results[0].error, /requires failed/);
});

test('manifest directory symlinks are rejected before reading workspace files', () => {
  const fixture = workspace();
  try {
    const external = path.join(fixture.root, 'external');
    mkdirSync(external);
    writeFileSync(
      path.join(external, 'verification-manifest.json'),
      JSON.stringify({ schemaVersion: 1, checks: [{ name: 'node:lint' }] }),
    );
    rmSync(path.join(fixture.root, '.forge'), { recursive: true, force: true });
    symlinkSync(external, path.join(fixture.root, '.forge'));
    assert.throws(() => applyVerificationManifest(fixture.root, discovered), /real directory/);
  } finally {
    fixture.cleanup();
  }
});

test('filesystem conditions remain metadata and do not become outcome branches', async () => {
  const calls = [];
  const steps = [
    executionStep('node:lint', 'lint', {
      dependsOn: [],
      condition: { exists: 'src' },
      enabled: true,
    }),
  ];
  const results = await runVerificationPlanAsync(steps, process.cwd(), {
    spawn: fakeSpawn({ lint: 0 }, calls),
  });
  assert.deepEqual(calls, ['lint']);
  assert.equal(results[0].status, 'passed');
});
