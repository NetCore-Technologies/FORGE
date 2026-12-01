import test from 'node:test';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, chmodSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { setTimeout as scheduleTimer, clearTimeout as clearTimer } from 'node:timers';
import os from 'node:os';
import path from 'node:path';
import { createVerificationPlan, runVerificationPlan, runVerificationPlanAsync } from '../src/verify.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-plan-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('Node profiles select progressively broader declared checks', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      scripts: { lint: 'eslint .', typecheck: 'tsc', test: 'node --test', build: 'node build.js', audit: 'npm audit' },
    }));
    assert.deepEqual(createVerificationPlan(f.root, { profile: 'quick' }).steps.map((step) => step.name), ['node:lint', 'node:typecheck', 'node:test']);
    assert.deepEqual(createVerificationPlan(f.root).steps.map((step) => step.name), ['node:lint', 'node:typecheck', 'node:test', 'node:build']);
    assert.ok(createVerificationPlan(f.root, { profile: 'release' }).steps.some((step) => step.name === 'node:audit'));
  } finally { f.cleanup(); }
});

test('npm verification plans fail closed before execution when lockfile integrity fails', () => {
  const f = fixture();
  try {
    const manifest = {
      name: 'forge-plan-lockfile-fixture', version: '1.0.0',
      scripts: { lint: 'node -e "process.exit(0)"' },
      dependencies: { example: '^1.0.0' },
    };
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify(manifest));
    const digest = createHash('sha512').update('fixture package').digest('base64');
    writeFileSync(path.join(f.root, 'package-lock.json'), JSON.stringify({
      name: manifest.name, version: manifest.version, lockfileVersion: 3, requires: true,
      packages: {
        '': { name: manifest.name, version: manifest.version, dependencies: { example: '^1.0.0' } },
        'node_modules/example': {
          name: 'example', version: '1.2.0',
          resolved: 'https://registry.npmjs.org/example/-/example-1.2.0.tgz',
          integrity: 'sha512-' + digest,
        },
      },
    }));
    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    assert.equal(plan.lockfilePreflight.status, 'passed');
    assert.equal(plan.lockfilePreflight.packageCount, 1);
    assert.deepEqual(plan.steps.map((step) => step.name), ['node:lint']);

    const invalid = JSON.parse(readFileSync(path.join(f.root, 'package-lock.json'), 'utf8'));
    delete invalid.packages['node_modules/example'].integrity;
    writeFileSync(path.join(f.root, 'package-lock.json'), JSON.stringify(invalid));
    assert.throws(
      () => createVerificationPlan(f.root, { profile: 'quick' }),
      /Lockfile integrity preflight failed/,
    );
  } finally {
    f.cleanup();
  }
});

test('non-npm package managers bypass the npm-only lockfile parser cleanly', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-pnpm-fixture',
      version: '1.0.0',
      packageManager: 'pnpm@9.0.0',
      scripts: { lint: 'pnpm exec eslint .' },
    }));
    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    assert.equal(plan.lockfilePreflight.status, 'not-applicable');
    assert.deepEqual(plan.steps.map((step) => step.name), ['node:lint']);
    assert.equal(plan.steps[0].command, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm');
  } finally {
    f.cleanup();
  }
});

test('pnpm workspaces plan recursive checks from package scripts, including workspace root', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-pnpm-workspace',
      version: '1.0.0',
      packageManager: 'pnpm@9.15.0',
      private: true,
    }));
    writeFileSync(path.join(f.root, 'pnpm-workspace.yaml'), [
      'packages:',
      '  - "packages/*"',
      '',
    ].join('\\n'));
    mkdirSync(path.join(f.root, 'packages', 'core'), { recursive: true });
    writeFileSync(path.join(f.root, 'packages', 'core', 'package.json'), JSON.stringify({
      name: '@fixture/core',
      version: '1.0.0',
      scripts: {
        lint: 'eslint .',
        typecheck: 'tsc --noEmit',
        test: 'node --test',
        build: 'node build.js',
      },
    }));

    const quick = createVerificationPlan(f.root, { profile: 'quick' });
    assert.equal(quick.lockfilePreflight.status, 'not-applicable');
    assert.deepEqual(quick.steps.map((step) => step.name), [
      'node:lint', 'node:typecheck', 'node:test',
    ]);
    assert.ok(quick.steps.every((step) => step.command === 'pnpm'));
    assert.deepEqual(quick.steps[0].args, [
      '--recursive', '--include-workspace-root', '--if-present', 'run', 'lint',
    ]);
    assert.deepEqual(quick.steps[1].args, [
      '--recursive', '--include-workspace-root', '--if-present', 'run', 'typecheck',
    ]);
    assert.deepEqual(quick.steps[2].args, [
      '--recursive', '--include-workspace-root', '--if-present', 'run', 'test',
    ]);

    const standard = createVerificationPlan(f.root, { profile: 'standard' });
    assert.deepEqual(standard.steps.map((step) => step.name), [
      'node:lint', 'node:typecheck', 'node:test', 'node:build',
      'css:lint', 'html:lint', 'shell:lint',
    ]);
    assert.deepEqual(standard.steps[3].args, [
      '--recursive', '--include-workspace-root', '--if-present', 'run', 'build',
    ]);
    for (const step of standard.steps.slice(4)) {
      assert.deepEqual(step.args.slice(0, 4), [
        '--recursive', '--include-workspace-root', '--if-present', 'run',
      ]);
    }
  } finally {
    f.cleanup();
  }
});

test('pnpm workspace detection works without packageManager metadata or a pnpm lockfile', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-pnpm-workspace-inferred',
      version: '1.0.0',
      private: true,
    }));
    writeFileSync(path.join(f.root, 'pnpm-workspace.yaml'), 'packages:\\n  - packages/*\\n');
    mkdirSync(path.join(f.root, 'apps', 'web'), { recursive: true });
    writeFileSync(path.join(f.root, 'apps', 'web', 'package.json'), JSON.stringify({
      name: 'web',
      scripts: { lint: 'eslint .' },
    }));
    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    assert.deepEqual(plan.steps.map((step) => step.name), ['node:lint', 'node:typecheck', 'node:test']);
    assert.ok(plan.steps.every((step) => step.command === 'pnpm'));
    assert.equal(plan.lockfilePreflight.status, 'not-applicable');
  } finally {
    f.cleanup();
  }
});

test('pnpm workspace commands use the Windows shim and shell contract', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-pnpm-windows',
      version: '1.0.0',
      packageManager: 'pnpm@9.15.0',
    }));
    writeFileSync(path.join(f.root, 'pnpm-workspace.yaml'), 'packages:\\n  - packages/*\\n');
    const plan = createVerificationPlan(f.root, { profile: 'quick', platform: 'win32' });
    assert.deepEqual(plan.steps.map((step) => step.name), ['node:lint', 'node:typecheck', 'node:test']);
    assert.ok(plan.steps.every((step) => step.command === 'pnpm.cmd' && step.shell === true));
    assert.ok(plan.steps.every((step) => step.args[0] === '--recursive'));
  } finally {
    f.cleanup();
  }
});

test('Yarn Classic workspaces run root scripts and all child workspace scripts', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-yarn-classic-root',
      version: '1.0.0',
      private: true,
      packageManager: 'yarn@1.22.22',
      workspaces: ['packages/*'],
      scripts: { lint: 'eslint .' },
    }));
    writeFileSync(path.join(f.root, 'yarn.lock'), '# yarn lockfile v1\\n');
    mkdirSync(path.join(f.root, 'packages', 'core'), { recursive: true });
    writeFileSync(path.join(f.root, 'packages', 'core', 'package.json'), JSON.stringify({
      name: '@fixture/core',
      version: '1.0.0',
      scripts: { lint: 'eslint .' },
    }));
    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    assert.deepEqual(plan.steps.map((step) => step.name), [
      'node:lint', 'node:lint:workspaces',
      'node:typecheck:workspaces', 'node:test:workspaces',
    ]);
    assert.equal(plan.steps[0].command, 'yarn');
    assert.deepEqual(plan.steps[0].args, ['run', 'lint']);
    assert.deepEqual(plan.steps[1].args, ['workspaces', 'run', 'lint']);
    assert.deepEqual(plan.steps[2].args, ['workspaces', 'run', 'typecheck']);
    assert.deepEqual(plan.steps[3].args, ['workspaces', 'run', 'test']);
    assert.ok(plan.steps.every((step) => step.shell === false));
  } finally {
    f.cleanup();
  }
});

test('Yarn Berry workspaces use foreach with all workspaces', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-yarn-berry-root',
      version: '1.0.0',
      private: true,
      packageManager: 'yarn@4.5.0',
      workspaces: { packages: ['packages/*'] },
      scripts: { lint: 'eslint .' },
    }));
    writeFileSync(path.join(f.root, 'yarn.lock'), '__metadata:\\n  version: 8\\n');
    mkdirSync(path.join(f.root, 'packages', 'web'), { recursive: true });
    writeFileSync(path.join(f.root, 'packages', 'web', 'package.json'), JSON.stringify({
      name: '@fixture/web',
      version: '1.0.0',
      scripts: { lint: 'eslint .' },
    }));
    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    assert.deepEqual(plan.steps.map((step) => step.name), ['node:lint', 'node:typecheck', 'node:test']);
    assert.deepEqual(plan.steps[0].args, ['workspaces', 'foreach', '--all', 'run', 'lint']);
    assert.deepEqual(plan.steps[1].args, ['workspaces', 'foreach', '--all', 'run', 'typecheck']);
    assert.deepEqual(plan.steps[2].args, ['workspaces', 'foreach', '--all', 'run', 'test']);
    assert.ok(plan.steps.every((step) => step.command === 'yarn'));
  } finally {
    f.cleanup();
  }
});

test('Yarn workspace detection infers Classic and Berry safely and uses Windows shims', () => {
  const classic = fixture(), berry = fixture();
  try {
    writeFileSync(path.join(classic.root, 'package.json'), JSON.stringify({
      name: 'forge-yarn-inferred',
      version: '1.0.0',
      workspaces: ['packages/*'],
    }));
    writeFileSync(path.join(classic.root, 'yarn.lock'), '# yarn lockfile v1\\n');
    const classicPlan = createVerificationPlan(classic.root, { profile: 'quick' });
    assert.deepEqual(classicPlan.steps.map((step) => step.name), [
      'node:lint:workspaces', 'node:typecheck:workspaces', 'node:test:workspaces',
    ]);
    assert.ok(classicPlan.steps.every((step) => step.command === 'yarn'));

    writeFileSync(path.join(berry.root, 'package.json'), JSON.stringify({
      name: 'forge-yarn-windows',
      version: '1.0.0',
      packageManager: 'yarn@4.5.0',
      workspaces: ['packages/*'],
    }));
    const windowsPlan = createVerificationPlan(berry.root, { profile: 'quick', platform: 'win32' });
    assert.ok(windowsPlan.steps.every((step) => step.command === 'yarn.cmd' && step.shell));
    assert.ok(windowsPlan.steps.every((step) => step.args[0] === 'workspaces'));
  } finally {
    classic.cleanup();
    berry.cleanup();
  }
});

test('Bun workspaces run root scripts and every child workspace script sequentially', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-bun-root',
      version: '1.0.0',
      private: true,
      packageManager: 'bun@1.2.5',
      workspaces: ['packages/*'],
      scripts: { lint: 'eslint .' },
    }));
    writeFileSync(path.join(f.root, 'bun.lock'), JSON.stringify({ lockfileVersion: 1 }));
    mkdirSync(path.join(f.root, 'packages', 'core'), { recursive: true });
    writeFileSync(path.join(f.root, 'packages', 'core', 'package.json'), JSON.stringify({
      name: '@fixture/core',
      version: '1.0.0',
      scripts: {
        lint: 'eslint .',
        typecheck: 'tsc --noEmit',
        test: 'node --test',
        build: 'node build.js',
      },
    }));

    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    assert.equal(plan.lockfilePreflight.status, 'not-applicable');
    assert.deepEqual(plan.steps.map((step) => step.name), [
      'node:lint', 'node:lint:workspaces',
      'node:typecheck:workspaces', 'node:test:workspaces',
    ]);
    assert.ok(plan.steps.every((step) => step.command === 'bun' && step.shell === false));
    assert.deepEqual(plan.steps[0].args, ['run', 'lint']);
    assert.deepEqual(plan.steps[1].args, [
      'run', '--sequential', '--workspaces', '--if-present', 'lint',
    ]);
    assert.deepEqual(plan.steps[2].args, [
      'run', '--sequential', '--workspaces', '--if-present', 'typecheck',
    ]);
    assert.deepEqual(plan.steps[3].args, [
      'run', '--sequential', '--workspaces', '--if-present', 'test',
    ]);
  } finally {
    f.cleanup();
  }
});

test('Bun workspace detection works from the Bun lockfile without packageManager metadata', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-bun-inferred',
      version: '1.0.0',
      workspaces: { packages: ['apps/*'] },
    }));
    writeFileSync(path.join(f.root, 'bun.lockb'), 'fixture-lock');
    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    assert.deepEqual(plan.steps.map((step) => step.name), [
      'node:lint:workspaces', 'node:typecheck:workspaces', 'node:test:workspaces',
    ]);
    assert.ok(plan.steps.every((step) => step.command === 'bun'));
    assert.deepEqual(plan.steps[0].args, [
      'run', '--sequential', '--workspaces', '--if-present', 'lint',
    ]);
  } finally {
    f.cleanup();
  }
});

test('Bun Windows plans invoke bun.exe directly without shell wrapping', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-bun-windows',
      version: '1.0.0',
      packageManager: 'bun@1.2.5',
      workspaces: ['packages/*'],
    }));
    writeFileSync(path.join(f.root, 'bun.lock'), '{}');
    const plan = createVerificationPlan(f.root, { profile: 'quick', platform: 'win32' });
    assert.ok(plan.steps.every((step) => step.command === 'bun.exe'));
    assert.ok(plan.steps.every((step) => step.shell === false));
    assert.ok(plan.steps.every((step) => step.args[0] === 'run'));
  } finally {
    f.cleanup();
  }
});

test('Bun single-package projects use Bun for declared scripts without requiring workspaces', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-bun-single',
      version: '1.0.0',
      packageManager: 'bun@1.2.5',
      scripts: { lint: 'eslint .' },
    }));
    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    assert.deepEqual(plan.steps.map((step) => step.name), ['node:lint']);
    assert.equal(plan.steps[0].command, 'bun');
    assert.deepEqual(plan.steps[0].args, ['run', 'lint']);
  } finally {
    f.cleanup();
  }
});

test('Python projects add syntax and pytest checks when tests exist', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pyproject.toml'), '[project]\nname = "fixture"\n');
    mkdirSync(path.join(f.root, 'tests', 'unit'), { recursive: true });
    writeFileSync(path.join(f.root, 'tests', 'unit', 'test_sample.py'), 'def test_sample():\n    assert True\n');
    const plan = createVerificationPlan(f.root);
    assert.deepEqual(plan.steps.map((step) => step.name), ['python:syntax', 'python:tests']);
    assert.deepEqual(plan.steps[1].args, ['-m', 'pytest', '-q']);
  } finally { f.cleanup(); }
});

test('Go and Rust manifests receive native toolchain checks', () => {
  const go = fixture(), rust = fixture();
  try {
    writeFileSync(path.join(go.root, 'go.mod'), 'module example.test/forge\n');
    assert.deepEqual(createVerificationPlan(go.root).steps.map((step) => step.name), ['go:tests', 'go:vet']);
    writeFileSync(path.join(rust.root, 'Cargo.toml'), '[package]\nname = "fixture"\n');
    assert.deepEqual(createVerificationPlan(rust.root).steps.map((step) => step.name), ['rust:tests', 'rust:format']);
    assert.ok(createVerificationPlan(rust.root, { profile: 'release' }).steps.some((step) => step.name === 'rust:clippy'));
  } finally { go.cleanup(); rust.cleanup(); }
});

test('invalid profiles and unsupported projects return actionable errors', () => {
  const f = fixture();
  try {
    assert.throws(() => createVerificationPlan(f.root, { profile: 'everything' }), /quick, standard, release/);
    assert.throws(() => createVerificationPlan(f.root), /no supported project checks found/);
  } finally { f.cleanup(); }
});

test('verification steps have a bounded default timeout and allow a caller override', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      scripts: { test: 'node -e "process.exit(0)"' },
    }));
    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    assert.equal(plan.steps[0].timeoutMs, 120_000);
    const result = runVerificationPlan(plan.steps, f.root, { timeoutMs: 5000 });
    assert.equal(result[0].status, 'passed');
    assert.equal(result[0].name, 'node:test');
  } finally { f.cleanup(); }
});

test('verification execution reports timed-out processes as errors instead of hanging', () => {
  const f = fixture();
  try {
    const result = runVerificationPlan([{
      adapter: 'node', name: 'node:slow', command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 5000)'], timeoutMs: 100,
    }], f.root);
    assert.equal(result[0].status, 'error');
    assert.match(result[0].error, /timed out|ETIMEDOUT/i);
  } finally { f.cleanup(); }
});

test('verification retries only transient process-start errors and records attempts', () => {
  const f = fixture();
  try {
    let calls = 0;
    const result = runVerificationPlan([{
      name: 'node:test', command: process.execPath, args: ['-e', 'process.exit(0)'],
    }], f.root, {
      retries: 2,
      retryDelayMs: 0,
      spawn: () => {
        calls += 1;
        if (calls < 3) {
          const error = new Error('temporary process table exhaustion');
          error.code = 'EAGAIN';
          return { error, status: null, signal: null, stdout: '', stderr: '' };
        }
        return { error: undefined, status: 0, signal: null, stdout: '', stderr: '' };
      },
    });
    assert.equal(calls, 3);
    assert.equal(result[0].status, 'passed');
    assert.equal(result[0].attempts, 3);
    assert.equal(result[0].retryCount, 2);
  } finally { f.cleanup(); }
});

test('synchronous retry backoff uses an injectable bounded random source', () => {
  const f = fixture();
  try {
    let calls = 0;
    let randomCalls = 0;
    const result = runVerificationPlan([{
      name: 'node:retry', command: process.execPath, args: [],
    }], f.root, {
      retries: 1,
      retryDelayMs: 0,
      random: () => { randomCalls += 1; return 0.25; },
      spawn: () => {
        calls += 1;
        if (calls === 1) {
          const error = new Error('temporary process table exhaustion');
          error.code = 'EAGAIN';
          return { error, status: null, signal: null, stdout: '', stderr: '' };
        }
        return { error: undefined, status: 0, signal: null, stdout: '', stderr: '' };
      },
    });
    assert.equal(result[0].status, 'passed');
    assert.equal(randomCalls, 1);

    assert.throws(() => runVerificationPlan([{
      name: 'node:invalid-random', command: process.execPath, args: [],
    }], f.root, {
      retries: 1,
      retryDelayMs: 0,
      random: () => 1,
      spawn: () => {
        const error = new Error('temporary process table exhaustion');
        error.code = 'EAGAIN';
        return { error, status: null, signal: null, stdout: '', stderr: '' };
      },
    }), /random must return a number in the range/);
  } finally { f.cleanup(); }
});

test('verification never retries ordinary command failures or timeouts', () => {
  const f = fixture();
  try {
    let calls = 0;
    const exitFailure = runVerificationPlan([{
      name: 'node:fail', command: process.execPath, args: [],
    }], f.root, {
      retries: 3,
      retryDelayMs: 0,
      spawn: () => {
        calls += 1;
        return { error: undefined, status: 9, signal: null, stdout: '', stderr: '' };
      },
    });
    assert.equal(calls, 1);
    assert.equal(exitFailure[0].status, 'failed');
    assert.equal(exitFailure[0].attempts, 1);

    calls = 0;
    const timeout = runVerificationPlan([{
      name: 'node:timeout', command: process.execPath, args: [],
    }], f.root, {
      retries: 3,
      retryDelayMs: 0,
      spawn: () => {
        calls += 1;
        const error = new Error('spawnSync timed out');
        error.code = 'ETIMEDOUT';
        return { error, status: null, signal: 'SIGTERM', stdout: '', stderr: '' };
      },
    });
    assert.equal(calls, 1);
    assert.equal(timeout[0].status, 'error');
    assert.equal(timeout[0].attempts, 1);
  } finally { f.cleanup(); }
});

test('verification retry policy validates bounded retry options', () => {
  const f = fixture();
  try {
    assert.throws(() => runVerificationPlan([], f.root, { retries: 6 }), /between 0 and 5/);
    assert.throws(() => runVerificationPlan([], f.root, { retryDelayMs: 6000 }), /between 0 and 5000/);
  } finally { f.cleanup(); }
});

test('verification emits ordered structured events for checks and transient retries', () => {
  const f = fixture();
  try {
    let calls = 0;
    const events = [];
    const result = runVerificationPlan([{
      name: 'node:test', command: process.execPath, args: ['-e', 'process.exit(0)'],
    }], f.root, {
      retries: 1,
      retryDelayMs: 0,
      correlationId: 'verification-test-123',
      onEvent: (event) => events.push(event),
      spawn: () => {
        calls += 1;
        if (calls === 1) {
          const error = new Error('temporary process creation failure');
          error.code = 'EAGAIN';
          return { error, status: null, signal: null, stdout: '', stderr: '' };
        }
        return { error: undefined, status: 0, signal: null, stdout: '', stderr: '' };
      },
    });
    assert.equal(result[0].status, 'passed');
    assert.deepEqual(events.map((event) => event.type), [
      'verification.check.started',
      'verification.check.retrying',
      'verification.check.completed',
    ]);
    assert.ok(events.every((event) => event.correlationId === 'verification-test-123'));
    assert.equal(events[1].reason, 'EAGAIN');
    assert.equal(events[2].retryCount, 1);
  } finally { f.cleanup(); }
});

test('verification honours per-step retry budgets over the global default', () => {
  const f = fixture();
  try {
    const calls = { one: 0, two: 0 };
    const result = runVerificationPlan([
      { name: 'node:one', command: process.execPath, args: ['one'], retryBudget: 2 },
      { name: 'node:two', command: process.execPath, args: ['two'], retryBudget: 0 },
    ], f.root, {
      retries: 1,
      retryDelayMs: 0,
      spawn: (_command, args) => {
        const key = args[0];
        calls[key] += 1;
        if ((key === 'one' && calls[key] <= 2) || key === 'two') {
          const error = new Error('temporary process resource pressure');
          error.code = 'EAGAIN';
          return { error, status: null, signal: null, stdout: '', stderr: '' };
        }
        return { error: undefined, status: 0, signal: null, stdout: '', stderr: '' };
      },
    });
    assert.equal(result.length, 2);
    assert.equal(result[0].status, 'passed');
    assert.equal(result[0].attempts, 3);
    assert.equal(result[0].retryCount, 2);
    assert.equal(result[1].status, 'error');
    assert.equal(result[1].attempts, 1);
    assert.equal(result[1].retryCount, 0);
  } finally { f.cleanup(); }
});

test('verification rejects invalid per-step retry budgets', () => {
  const f = fixture();
  try {
    assert.throws(() => runVerificationPlan([{ name: 'bad', retryBudget: 6 }], f.root), /step retryBudget/);
  } finally { f.cleanup(); }
});


test('TypeScript projects use the local compiler without downloading tools', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }));
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(path.join(f.root, 'node_modules', '.bin', 'tsc'), '#!/bin/sh\\nexit 0\\n');
    const plan = createVerificationPlan(f.root);
    assert.deepEqual(plan.steps.map((step) => step.name), ['typescript:typecheck']);
    assert.deepEqual(plan.steps[0].args, ['--noEmit']);
    assert.equal(plan.steps[0].command, path.join(f.root, 'node_modules', '.bin', 'tsc'));
  } finally { f.cleanup(); }
});

test('Java Maven and Gradle projects use local wrappers when present', () => {
  const maven = fixture(), gradle = fixture();
  try {
    writeFileSync(path.join(maven.root, 'pom.xml'), '<project/>');
    writeFileSync(path.join(maven.root, 'mvnw'), '#!/bin/sh\\nexit 0\\n');
    const mavenPlan = createVerificationPlan(maven.root);
    assert.deepEqual(mavenPlan.steps.map((step) => step.name), ['java:maven']);
    assert.equal(mavenPlan.steps[0].command, path.join(maven.root, 'mvnw'));
    assert.deepEqual(mavenPlan.steps[0].args, ['-B', 'verify']);

    writeFileSync(path.join(gradle.root, 'build.gradle.kts'), 'plugins {}');
    writeFileSync(path.join(gradle.root, 'gradlew'), '#!/bin/sh\\nexit 0\\n');
    const gradlePlan = createVerificationPlan(gradle.root);
    assert.deepEqual(gradlePlan.steps.map((step) => step.name), ['java:gradle']);
    assert.equal(gradlePlan.steps[0].command, path.join(gradle.root, 'gradlew'));
    assert.deepEqual(gradlePlan.steps[0].args, ['check']);
  } finally { maven.cleanup(); gradle.cleanup(); }
});

test('Java wrapper adapters execute the declared Maven and Gradle checks', (context) => {
  if (process.platform === 'win32') return context.skip('POSIX executable wrapper fixture is used');
  const maven = fixture(), gradle = fixture();
  try {
    writeFileSync(path.join(maven.root, 'pom.xml'), '<project/>');
    const mavenWrapper = path.join(maven.root, 'mvnw');
    writeFileSync(mavenWrapper, [
      '#!/usr/bin/env node',
      'if (process.argv[2] !== "-B" || process.argv[3] !== "verify") process.exit(9);',
      'process.stdout.write("maven adapter ok");',
      '',
    ].join('\n'));
    chmodSync(mavenWrapper, 0o755);
    const mavenResult = runVerificationPlan(createVerificationPlan(maven.root).steps, maven.root, { capture: true });
    assert.equal(mavenResult[0].status, 'passed');
    assert.match(mavenResult[0].output, /maven adapter ok/);

    writeFileSync(path.join(gradle.root, 'build.gradle.kts'), 'plugins {}');
    const gradleWrapper = path.join(gradle.root, 'gradlew');
    writeFileSync(gradleWrapper, [
      '#!/usr/bin/env node',
      'if (process.argv[2] !== "check") process.exit(9);',
      'process.stdout.write("gradle adapter ok");',
      '',
    ].join('\n'));
    chmodSync(gradleWrapper, 0o755);
    const gradleResult = runVerificationPlan(createVerificationPlan(gradle.root).steps, gradle.root, { capture: true });
    assert.equal(gradleResult[0].status, 'passed');
    assert.match(gradleResult[0].output, /gradle adapter ok/);
  } finally { maven.cleanup(); gradle.cleanup(); }
});

test('CSS, HTML and shell quality checks run only when explicitly declared', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      scripts: { 'lint:css': 'stylelint **/*.css', 'lint:html': 'html-validate **/*.html', 'lint:shell': 'shellcheck **/*.sh' },
    }));
    const plan = createVerificationPlan(f.root);
    assert.deepEqual(plan.steps.map((step) => step.name), ['css:lint', 'html:lint', 'shell:lint']);
  } finally { f.cleanup(); }
});

test('async verification times out and terminates the entire child process group', async () => {
  const f = fixture();
  const marker = path.join(f.root, 'descendant-finished');
  try {
    if (process.platform === 'win32') return;
    const descendant = "setTimeout(() => require('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'alive'), 900);";
    const parent = "const { spawn } = require('node:child_process'); spawn("
      + JSON.stringify(process.execPath) + ", ['-e', " + JSON.stringify(descendant)
      + "], { stdio: 'ignore' }); setInterval(() => {}, 1000);";
    const results = await runVerificationPlanAsync([{
      name: 'node:timeout-tree', command: process.execPath, args: ['-e', parent],
    }], f.root, { timeoutMs: 180, killGraceMs: 200 });
    assert.equal(results[0].status, 'error');
    assert.equal(results[0].errorCode, 'ETIMEDOUT');
    await delay(1000);
    assert.equal(existsSync(marker), false);
  } finally { f.cleanup(); }
});

test('async verification propagates caller cancellation and skips checks not yet started', async () => {
  const f = fixture();
  const controller = new globalThis.AbortController();
  try {
    const marker = path.join(f.root, 'should-not-start');
    const events = [];
    const checks = [
      { name: 'node:slow', command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] },
      { name: 'node:later', command: process.execPath, args: [
        '-e', "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'started')",
      ] },
    ];
    const timer = scheduleTimer(() => controller.abort(new Error('cancelled by caller')), 100);
    try {
      const results = await runVerificationPlanAsync(checks, f.root, {
        signal: controller.signal,
        onEvent: (event) => events.push(event),
      });
      assert.equal(results[0].status, 'cancelled');
      assert.equal(results[1].status, 'skipped');
      assert.equal(existsSync(marker), false);
      assert.ok(events.some((event) => event.type === 'verification.check.cancelled'));
      assert.ok(events.some((event) => event.type === 'verification.check.skipped' && event.reason === 'cancelled'));
    } finally { clearTimer(timer); }
  } finally { f.cleanup(); }
});

test('async verification bounds captured output and reports an output-limit error', async () => {
  const f = fixture();
  try {
    const results = await runVerificationPlanAsync([{
      name: 'node:output', command: process.execPath,
      args: ['-e', "process.stdout.write('x'.repeat(4096)); setInterval(() => {}, 1000)"],
    }], f.root, { capture: true, maxOutputBytes: 1024, timeoutMs: 5000 });
    assert.equal(results[0].status, 'error');
    assert.equal(results[0].errorCode, 'EOUTPUTLIMIT');
  } finally { f.cleanup(); }
});

test('async verification retries only transient spawn errors and honours per-step budgets', async () => {
  const f = fixture();
  const calls = { retry: 0, 'no-retry': 0 };
  try {
    const spawn = (_command, args) => {
      const child = new EventEmitter();
      child.pid = undefined;
      child.kill = () => true;
      child.stdout = null;
      child.stderr = null;
      process.nextTick(() => {
        const key = args[0];
        calls[key] += 1;
        if (key === 'retry' && calls[key] <= 2) {
          const error = new Error('temporary process table pressure');
          error.code = 'EAGAIN';
          child.emit('error', error);
          child.emit('close', null, null);
        } else if (key === 'no-retry') {
          const error = new Error('temporary process table pressure');
          error.code = 'EMFILE';
          child.emit('error', error);
          child.emit('close', null, null);
        } else {
          child.emit('close', 0, null);
        }
      });
      return child;
    };
    const results = await runVerificationPlanAsync([
      { name: 'node:retry', command: 'fake', args: ['retry'], retryBudget: 2 },
      { name: 'node:no-retry', command: 'fake', args: ['no-retry'], retryBudget: 0 },
    ], f.root, { retries: 1, retryDelayMs: 0, spawn });
    assert.equal(calls.retry, 3);
    assert.equal(results[0].status, 'passed');
    assert.equal(results[0].attempts, 3);
    assert.equal(results[0].retryCount, 2);
    assert.equal(calls['no-retry'], 1);
    assert.equal(results[1].status, 'error');
    assert.equal(results[1].attempts, 1);
    assert.equal(results[1].retryCount, 0);
  } finally { f.cleanup(); }
});

test('async verification does not retry ordinary non-zero process exits', async () => {
  const f = fixture();
  let calls = 0;
  try {
    const spawn = () => {
      calls += 1;
      const child = new EventEmitter();
      child.pid = undefined;
      child.kill = () => true;
      child.stdout = null;
      child.stderr = null;
      process.nextTick(() => child.emit('close', 17, null));
      return child;
    };
    const results = await runVerificationPlanAsync([{
      name: 'node:fail', command: 'fake', args: [],
    }], f.root, { retries: 3, spawn });
    assert.equal(calls, 1);
    assert.equal(results[0].status, 'failed');
    assert.equal(results[0].attempts, 1);
  } finally { f.cleanup(); }
});

test('async verification scheduler enforces its worker cap and preserves discovered result order', async () => {
  const f = fixture();
  let active = 0;
  let maximumActive = 0;
  const spawn = () => {
    const child = new EventEmitter();
    child.pid = undefined;
    child.kill = () => true;
    child.stdout = null;
    child.stderr = null;
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    scheduleTimer(() => {
      active -= 1;
      child.emit('close', 0, null);
    }, 40);
    return child;
  };
  try {
    const steps = ['first', 'second', 'third', 'fourth', 'fifth'].map((name) => ({
      name: 'fixture:' + name,
      command: 'fake',
      args: [name],
    }));
    const results = await runVerificationPlanAsync(steps, f.root, {
      concurrency: 2,
      timeoutMs: 2000,
      spawn,
    });
    assert.equal(maximumActive, 2);
    assert.equal(active, 0);
    assert.deepEqual(results.map((item) => item.name), steps.map((item) => item.name));
    assert.ok(results.every((item) => item.status === 'passed'));
  } finally {
    f.cleanup();
  }
});

test('async verification validates concurrency before spawning and retains sequential default', async () => {
  const f = fixture();
  let calls = 0;
  const spawn = () => {
    calls += 1;
    const child = new EventEmitter();
    child.pid = undefined;
    child.kill = () => true;
    child.stdout = null;
    child.stderr = null;
    process.nextTick(() => child.emit('close', 0, null));
    return child;
  };
  try {
    await assert.rejects(runVerificationPlanAsync([{
      name: 'fixture:invalid', command: 'fake', args: [],
    }], f.root, { concurrency: 9, spawn }), /concurrency must be an integer between 1 and 8/);
    assert.equal(calls, 0);

    const sequential = await runVerificationPlanAsync([
      { name: 'fixture:one', command: 'fake', args: ['one'] },
      { name: 'fixture:two', command: 'fake', args: ['two'] },
    ], f.root, { spawn });
    assert.equal(calls, 2);
    assert.deepEqual(sequential.map((item) => item.status), ['passed', 'passed']);
  } finally {
    f.cleanup();
  }
});

test('transient spawn retries use deterministic exponential backoff with bounded jitter', async () => {
  const f = fixture();
  let calls = 0;
  const delays = [];
  const spawn = () => {
    calls += 1;
    const child = new EventEmitter();
    child.pid = undefined;
    child.kill = () => true;
    child.stdout = null;
    child.stderr = null;
    process.nextTick(() => {
      if (calls <= 3) {
        const error = new Error('temporary process table pressure');
        error.code = 'EAGAIN';
        child.emit('error', error);
        child.emit('close', null, null);
      } else {
        child.emit('close', 0, null);
      }
    });
    return child;
  };
  try {
    const results = await runVerificationPlanAsync([{
      name: 'fixture:backoff',
      command: 'fake',
      args: [],
      retryBudget: 3,
    }], f.root, {
      spawn,
      retryDelayMs: 20,
      random: () => 0,
      sleep: async (milliseconds) => { delays.push(milliseconds); },
    });
    assert.equal(results[0].status, 'passed');
    assert.equal(results[0].attempts, 4);
    assert.equal(results[0].retryCount, 3);
    assert.deepEqual(delays, [20, 40, 80]);
  } finally {
    f.cleanup();
  }
});

test('retry backoff rejects invalid injected randomness', async () => {
  const f = fixture();
  const spawn = () => {
    const child = new EventEmitter();
    child.pid = undefined;
    child.kill = () => true;
    child.stdout = null;
    child.stderr = null;
    process.nextTick(() => {
      const error = new Error('temporary process table pressure');
      error.code = 'EAGAIN';
      child.emit('error', error);
      child.emit('close', null, null);
    });
    return child;
  };
  try {
    await assert.rejects(runVerificationPlanAsync([{
      name: 'fixture:invalid-random', command: 'fake', args: [],
    }], f.root, {
      spawn,
      retries: 1,
      retryDelayMs: 1,
      random: () => 1,
      sleep: async () => {},
    }), /random must return a number/);
  } finally {
    f.cleanup();
  }
});
