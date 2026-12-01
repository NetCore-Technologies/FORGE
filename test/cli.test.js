import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as scheduleTimer, clearTimeout as clearTimer } from 'node:timers';
import os from 'node:os';
import path from 'node:path';
import { request as httpRequest } from 'node:http';
import { main } from '../src/cli.js';
const CANONICAL_ROADMAP_COMPLETED_COUNT = readFileSync(new URL('../docs/ROADMAP.md', import.meta.url), 'utf8')
  .split(String.fromCharCode(10)).filter((line) => line.startsWith('- [x] **F')).length;
const PACKAGE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
import { createGuiServer, getGuiOverview } from '../src/gui.js';

function fixture() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'forge-test-'));
  const out = { value: '' };
  const err = { value: '' };
  const io = {
    stdout: { write: (chunk) => { out.value += String(chunk); } },
    stderr: { write: (chunk) => { err.value += String(chunk); } },
  };
  return { cwd, out, err, io, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}

test('forge update --check reports the detected installation source', async () => {
  const f = fixture();
  try {
    const code = await main(['update', '--check', '--json'], {
      cwd: f.cwd, ...f.io,
      checkForUpdates: async () => ({
        currentVersion: '1.0.0',
        installation: { source: 'installer', channel: 'development', ref: 'latest/development' },
        supported: true, updateAvailable: true,
        target: { ref: 'latest/development', commit: 'a'.repeat(40) },
        message: 'An update is available.',
      }),
    });
    assert.equal(code, 0);
    assert.equal(JSON.parse(f.out.value).installation.source, 'installer');
    assert.equal(JSON.parse(f.out.value).updateAvailable, true);
  } finally { f.cleanup(); }
});

test('forge update requires confirmation and applies only after approval', async () => {
  const f = fixture();
  let applied = false;
  const status = {
    currentVersion: '1.0.0',
    installation: { source: 'apt', channel: 'stable', ref: 'stable' },
    supported: true, updateAvailable: true, target: { version: '1.1.0', ref: 'stable' },
    message: 'A newer package is available.',
  };
  try {
    let code = await main(['update'], {
      cwd: f.cwd, ...f.io,
      checkForUpdates: async () => status,
      confirmUpdate: async () => false,
      applyUpdate: async () => { applied = true; },
    });
    assert.equal(code, 0);
    assert.equal(applied, false);
    assert.match(f.out.value, /forge update --yes/);
    f.out.value = '';
    code = await main(['update', '--yes', '--json'], {
      cwd: f.cwd, ...f.io,
      checkForUpdates: async () => status,
      applyUpdate: async () => { applied = true; return { updated: true, message: 'Updated.' }; },
    });
    assert.equal(code, 0);
    assert.equal(applied, true);
    assert.equal(JSON.parse(f.out.value).applied, true);
  } finally { f.cleanup(); }
});

test('forge update rejects conflicting flags and supports unsupported install reporting', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['update', '--check', '--yes'], { cwd: f.cwd, ...f.io }), 2);
    f.out.value = '';
    const code = await main(['update', '--check', '--json'], {
      cwd: f.cwd, ...f.io,
      checkForUpdates: async () => ({
        currentVersion: '1.0.0', installation: { source: 'unknown', channel: 'unknown' },
        supported: false, updateAvailable: false, target: null, message: 'Unmanaged installation.',
      }),
    });
    assert.equal(code, 0);
    assert.equal(JSON.parse(f.out.value).supported, false);
  } finally { f.cleanup(); }
});

test('recommend command suggests local next steps without starting a workflow', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'recommend-cli-fixture',
      version: '1.0.0',
      scripts: { test: 'node --test' },
    }));
    const code = await main(['recommend', '--json'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.source, 'deterministic-local-signals');
    assert.ok(result.recommendations.some((item) => item.id === 'first-verification'));
    assert.ok(result.recommendations.every((item) => item.automaticAction === false));
  } finally { f.cleanup(); }
});

test('AI plan CLI drafts only from discovered checks and never executes model output', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'ai-plan-cli-fixture',
      scripts: { test: 'node -e "process.exit(0)"', lint: 'node -e "process.exit(0)"' },
    }));
    const calls = [];
    const fetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/api/tags')) {
        return { ok: true, json: async () => ({ models: [{ name: 'qwen2.5-coder:7b' }] }) };
      }
      return {
        ok: true,
        json: async () => ({
          response: JSON.stringify({
            selectedChecks: ['node:test'],
            rationale: 'Run the project tests.',
            riskNotes: [],
          }),
        }),
      };
    };
    const code = await main([
      'ai', 'plan', '--model', 'qwen2.5-coder:7b', '--goal', 'Run tests only',
      '--profile', 'quick', '--json',
    ], { cwd: f.cwd, ...f.io, fetch });
    assert.equal(code, 0);
    const draft = JSON.parse(f.out.value.trim());
    assert.equal(draft.executed, false);
    assert.equal(draft.approvalRequired, true);
    assert.deepEqual(draft.selectedChecks.map((item) => item.name), ['node:test']);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].options.redirect, 'error');
    assert.doesNotMatch(calls[1].options.body, /node -e/);
  } finally { f.cleanup(); }
});

test('roadmap command searches the canonical feature catalogue without running project commands', async () => {
  const f = fixture();
  try {
    const code = await main(['roadmap', '--search', 'F0136', '--json'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.totalFeatures, 1000);
    assert.equal(result.completedFeatures, CANONICAL_ROADMAP_COMPLETED_COUNT);
    assert.equal(result.matchedFeatures, 1);
    assert.equal(result.domains[0].features[0].featureId, 'F0136');
    assert.equal(result.domains[0].features[0].title, 'Java Maven test adapter');
    assert.equal(result.domains[0].features[0].complete, true);
  } finally { f.cleanup(); }
});

test('roadmap command validates filters and output limits', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['roadmap', '--domain', '21'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /domain must be between 1 and 20/);
    f.err.value = '';
    assert.equal(await main(['roadmap', '--status', 'unknown'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /status must be all, complete or planned/);
  } finally { f.cleanup(); }
});

test('help and version are available without a project', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['--help'], { cwd: f.cwd, ...f.io }), 0);
    assert.match(f.out.value, /FORGE .*local-first developer workbench/);
    f.out.value = '';
    assert.equal(await main(['--version'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(f.out.value, PACKAGE_VERSION + '\n');
  } finally { f.cleanup(); }
});

test('backends lists the actual project-native checks for Node Python Go Rust and Java', async () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.cwd, 'tests'), { recursive: true });
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    writeFileSync(path.join(f.cwd, 'pyproject.toml'), '[project]\\nname = "fixture"\\n');
    writeFileSync(path.join(f.cwd, 'tests', 'test_sample.py'), 'def test_sample(): assert True\\n');
    writeFileSync(path.join(f.cwd, 'go.mod'), 'module example.test/fixture\\n');
    writeFileSync(path.join(f.cwd, 'Cargo.toml'), '[package]\\nname = "fixture"\\n');
    writeFileSync(path.join(f.cwd, 'pom.xml'), '<project/>');
    writeFileSync(path.join(f.cwd, 'build.gradle'), 'plugins {}\\n');
    const code = await main(['backends', '--json'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.command, 'backends');
    assert.equal(result.profile, 'standard');
    assert.deepEqual(result.backends.map((backend) => backend.id), ['node', 'python', 'go', 'rust', 'java']);
    const checks = result.backends.flatMap((backend) => backend.checks.map((check) => check.name));
    assert.ok(checks.includes('python:syntax'));
    assert.ok(checks.includes('python:tests'));
    assert.ok(checks.includes('go:tests'));
    assert.ok(checks.includes('go:vet'));
    assert.ok(checks.includes('rust:tests'));
    assert.ok(checks.includes('java:maven'));
    assert.ok(checks.includes('java:gradle'));
  } finally { f.cleanup(); }
});

test('init creates a private, default-deny workspace and refuses accidental replacement', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['init'], { cwd: f.cwd, ...f.io }), 0);
    const config = JSON.parse(readFileSync(path.join(f.cwd, '.forge/config.json'), 'utf8'));
    assert.equal(config.version, 2);
    assert.deepEqual(config.verification, { profile: 'standard' });
    assert.deepEqual(config.retention, { maxEvents: 5000 });
    const policy = JSON.parse(readFileSync(path.join(f.cwd, '.forge/policy.json'), 'utf8'));
    assert.deepEqual(policy, { version: 2, default: 'deny', allow: [], deny: [] });
    assert.equal(await main(['init'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /already initialised/);
  } finally { f.cleanup(); }
});

test('configuration migration upgrades v1 files and is idempotent', async () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.cwd, '.forge'));
    writeFileSync(path.join(f.cwd, '.forge/config.json'), JSON.stringify({
      version: 1, project: 'legacy-project', createdAt: '2026-01-01T00:00:00.000Z', evidenceFile: '.forge/events.jsonl',
    }));
    f.out.value = '';
    assert.equal(await main(['config', 'migrate', '--json'], { cwd: f.cwd, ...f.io }), 0);
    assert.deepEqual(JSON.parse(f.out.value.trim()), {
      command: 'config migrate', status: 'migrated', fromVersion: 1, version: 2,
    });
    const upgraded = JSON.parse(readFileSync(path.join(f.cwd, '.forge/config.json'), 'utf8'));
    assert.equal(upgraded.project, 'legacy-project');
    assert.deepEqual(upgraded.verification, { profile: 'standard' });
    assert.deepEqual(upgraded.retention, { maxEvents: 5000 });
    f.out.value = '';
    assert.equal(await main(['config', 'migrate', '--json'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(JSON.parse(f.out.value.trim()).status, 'current');
  } finally { f.cleanup(); }
});

test('configuration settings validate values and control the default verification profile', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    f.out.value = '';
    assert.equal(await main(['config', 'set', 'verification.profile', 'release', '--json'], { cwd: f.cwd, ...f.io }), 0);
    assert.deepEqual(JSON.parse(f.out.value.trim()), {
      command: 'config set', key: 'verification.profile', value: 'release', status: 'updated',
    });
    f.out.value = '';
    assert.equal(await main(['config', 'set', 'retention.maxEvents', '250'], { cwd: f.cwd, ...f.io }), 0);
    const config = JSON.parse(readFileSync(path.join(f.cwd, '.forge/config.json'), 'utf8'));
    assert.equal(config.verification.profile, 'release');
    assert.equal(config.retention.maxEvents, 250);
    for (const [key, value] of [
      ['verification.resourceBudget.maxConcurrency', '2'],
      ['verification.resourceBudget.maxCheckTimeoutSeconds', '30'],
      ['verification.resourceBudget.maxOutputBytes', '4096'],
      ['verification.resourceBudget.maxChecksPerRun', '12'],
    ]) {
      f.out.value = '';
      assert.equal(await main(['config', 'set', key, value, '--json'], { cwd: f.cwd, ...f.io }), 0);
    }
    const budgetConfig = JSON.parse(readFileSync(path.join(f.cwd, '.forge/config.json'), 'utf8'));
    assert.deepEqual(budgetConfig.verification.resourceBudget, {
      maxConcurrency: 2,
      maxCheckTimeoutSeconds: 30,
      maxOutputBytes: 4096,
      maxChecksPerRun: 12,
    });
    f.out.value = '';
    assert.equal(await main(['config', 'set', 'verification.environmentAllowlist', 'DEPLOY_REGION,API_BASE_URL', '--json'], { cwd: f.cwd, ...f.io }), 0);
    assert.deepEqual(JSON.parse(f.out.value.trim()).value, ['DEPLOY_REGION', 'API_BASE_URL']);
    const environmentConfig = JSON.parse(readFileSync(path.join(f.cwd, '.forge/config.json'), 'utf8'));
    assert.deepEqual(environmentConfig.verification.environmentAllowlist, ['DEPLOY_REGION', 'API_BASE_URL']);
    f.out.value = '';
    assert.equal(await main(['config', 'show'], { cwd: f.cwd, ...f.io }), 0);
    assert.deepEqual(JSON.parse(f.out.value.trim()).verification.environmentAllowlist, ['DEPLOY_REGION', 'API_BASE_URL']);
    f.out.value = '';
    assert.equal(await main(['config', 'set', 'verification.environmentAllowlist', 'none'], { cwd: f.cwd, ...f.io }), 0);
    assert.deepEqual(JSON.parse(readFileSync(path.join(f.cwd, '.forge/config.json'), 'utf8')).verification.environmentAllowlist, []);
    f.err.value = '';
    assert.equal(await main(['config', 'set', 'verification.environmentAllowlist', 'NODE_OPTIONS'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /execution-sensitive/);
    f.out.value = '';
    assert.equal(await main(['config', 'show'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(JSON.parse(f.out.value.trim()).verification.resourceBudget.maxConcurrency, 2);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--concurrency', '3', '--dry-run'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /exceeds this project's budget of 2 workers/);
    f.err.value = '';
    assert.equal(await main(['engine', 'plan', '.', '--profile', 'quick', '--concurrency', '3', '--json'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /resource budget of 2 workers/);
    f.err.value = '';
    assert.equal(await main(['config', 'set', 'retention.maxEvents', '20'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /between 100 and 50000/);
    f.err.value = '';
    assert.equal(await main(['config', 'set', 'unknown.value', 'x'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /unsupported configuration key/);
  } finally { f.cleanup(); }
});



test('verify can select named planned checks without executing unrelated checks', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'selected-check-fixture',
      scripts: { lint: 'node -e "process.exit(9)"', test: 'node -e "process.exit(0)"' },
    }));
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--only', 'node:test', '--dry-run', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const plan = JSON.parse(f.out.value.trim());
    assert.deepEqual(plan.selectedChecks, ['node:test']);
    assert.deepEqual(plan.checks.map((check) => check.name), ['node:test']);
    f.out.value = '';
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--only', 'node:test'], { cwd: f.cwd, ...f.io }), 0);
    assert.match(f.out.value, /1\/1 checks passed/);
    assert.equal(readFileSync(path.join(f.cwd, '.forge/events.jsonl'), 'utf8').includes('"name":"node:lint"'), false);
  } finally { f.cleanup(); }
});

test('verify rejects unknown and empty selected check names', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'selected-check-invalid-fixture', scripts: { test: 'node --test' },
    }));
    assert.equal(await main(['verify', '.', '--only', 'python:tests'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /no longer in this project plan/);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--only', ','], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /empty check name/);
  } finally { f.cleanup(); }
});


test('verify can preview and rerun only failed checks from the latest verification', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    const manifest = {
      name: 'failed-rerun-fixture',
      scripts: { lint: 'node -e "process.exit(8)"', test: 'node -e "process.exit(0)"' },
    };
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify(manifest));
    assert.equal(await main(['verify', '.', '--profile', 'quick'], { cwd: f.cwd, ...f.io }), 1);
    manifest.scripts.lint = 'node -e "process.exit(0)"';
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify(manifest));
    f.out.value = '';
    assert.equal(await main(['verify', '.', '--failed-only', '--dry-run', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const plan = JSON.parse(f.out.value.trim());
    assert.equal(plan.selectionMode, 'failed-only');
    assert.deepEqual(plan.selectedChecks, ['node:lint']);
    assert.deepEqual(plan.checks.map((check) => check.name), ['node:lint']);
    f.out.value = '';
    assert.equal(await main(['verify', '.', '--failed-only', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.status, 'passed');
    assert.equal(result.selectionMode, 'failed-only');
    assert.deepEqual(result.selectedChecks, ['node:lint']);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--failed-only'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /latest verification to have failed/);
  } finally { f.cleanup(); }
});

test('failed-only verification rejects missing history and conflicting selection flags', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'failed-only-empty-fixture', scripts: { test: 'node --test' },
    }));
    assert.equal(await main(['verify', '.', '--failed-only'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /latest verification to have failed/);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--only', 'node:test', '--failed-only'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /cannot be combined with --only/);
  } finally { f.cleanup(); }
});



test('verify streams structured JSON Lines without leaking child output', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    f.out.value = '';
    f.err.value = '';
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'stream-json-fixture',
      scripts: { test: 'node -e "process.stdout.write(\'do-not-leak\')"' },
    }));
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--stream-json'], { cwd: f.cwd, ...f.io }), 0);
    assert.ok(f.out.value.trim(), 'stream output missing: ' + f.err.value);
    const events = f.out.value.trim().split(String.fromCharCode(10)).map((line) => JSON.parse(line));
    assert.deepEqual(events.map((event) => event.type), [
      'verification.check.started',
      'verification.check.completed',
      'verification.completed',
    ]);
    assert.ok(events.every((event) => event.correlationId));
    assert.doesNotMatch(f.out.value, /do-not-leak/);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--stream-json', '--json'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /cannot be combined with --json/);
  } finally { f.cleanup(); }
});


test('verify supports per-check retry budgets with strict name and range validation', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'per-check-retry-fixture',
      scripts: { lint: 'node -e "process.exit(0)"', test: 'node -e "process.exit(0)"' },
    }));
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--retries', '1', '--retry-budget', 'node:lint=3,node:test=0', '--dry-run', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const plan = JSON.parse(f.out.value.trim());
    assert.deepEqual(plan.checks.map((check) => [check.name, check.retryBudget]), [['node:lint', 3], ['node:test', 0]]);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--retry-budget', 'node:missing=1', '--dry-run'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /unknown check/);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--retry-budget', 'node:test=4', '--dry-run'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /CHECK=0..3 syntax/);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--retry-budget', 'node:test=1,node:test=2', '--dry-run'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /duplicate check/);
  } finally { f.cleanup(); }
});


test('verify CLI maps SIGINT-style cancellation to exit 130 and does not start later checks', async () => {
  const f = fixture();
  const controller = new globalThis.AbortController();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    f.out.value = '';
    f.err.value = '';
    const marker = path.join(f.cwd, 'must-not-start');
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'cancel-verification-fixture',
      scripts: {
        lint: 'node -e "setInterval(() => {}, 1000)"',
        test: "node -e \"require('node:fs').writeFileSync('" + marker.replaceAll('\\', '/') + "', 'started')\"",
      },
    }));
    const timer = scheduleTimer(() => controller.abort(new Error('test interruption')), 120);
    try {
      const code = await main(['verify', '.', '--profile', 'quick', '--only', 'node:lint,node:test'], {
        cwd: f.cwd, ...f.io, signal: controller.signal,
      });
      assert.equal(code, 130);
      assert.match(f.out.value, /Verification cancelled/);
      assert.equal(existsSync(marker), false);
    } finally { clearTimer(timer); }
  } finally { f.cleanup(); }
});

test('verify exposes a bounded retry budget in dry-run plans', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'retry-plan-fixture', scripts: { test: 'node -e "process.exit(0)"' },
    }));
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--retries', '2', '--dry-run', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const plan = JSON.parse(f.out.value.trim());
    assert.equal(plan.checks[0].retryBudget, 2);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--retries', '4', '--dry-run'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /between 0 and 3/);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--retries', '--dry-run'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /between 0 and 3/);
  } finally { f.cleanup(); }
});

test('verify timeout limits are range-checked and shown in dry-run plans', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'timeout-plan-fixture', scripts: { test: 'node -e "process.exit(0)"' },
    }));
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--timeout', '2', '--dry-run', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const plan = JSON.parse(f.out.value.trim());
    assert.equal(plan.checks[0].timeoutMs, 2000);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--timeout', '0', '--dry-run'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /between 1 and 1800 seconds/);
    f.err.value = '';
    assert.equal(await main(['verify', '.', '--timeout', '--dry-run'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /between 1 and 1800 seconds/);
  } finally { f.cleanup(); }
});

test('verify dry-run prints a plan without executing scripts or recording a verification event', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'dry-run-fixture',
      scripts: { lint: 'node -e "process.exit(42)"', test: 'node --test' },
    }));
    f.out.value = '';
    assert.equal(await main(['verify', '.', '--dry-run', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.dryRun, true);
    assert.equal(report.profile, 'standard');
    assert.deepEqual(report.checks.map((check) => check.name), ['node:lint', 'node:test']);
    assert.equal(readFileSync(path.join(f.cwd, '.forge/events.jsonl'), 'utf8'), '');
  } finally { f.cleanup(); }
});

test('verify writes JUnit XML for successful checks and includes it in JSON metadata', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'junit-success-fixture',
      scripts: { test: 'node -e "process.stdout.write(\'passed\')"' },
    }));
    f.out.value = '';
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--junit', 'reports/junit.xml', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.status, 'passed');
    assert.equal(result.junitReport, 'reports/junit.xml');
    const xml = readFileSync(path.join(f.cwd, 'reports/junit.xml'), 'utf8');
    assert.match(xml, /<testsuite name="FORGE verification \(quick\)" tests="1" failures="0" errors="0"/);
    assert.match(xml, /<testcase classname="node" name="node:test"/);
    assert.match(xml, /<\/testsuite>/);
  } finally { f.cleanup(); }
});

test('verify writes failing checks as JUnit failures without leaking command output', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'junit-failure-fixture',
      scripts: { test: 'node -e "process.stdout.write(\'private-output\'); process.exit(7)"' },
    }));
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--junit', 'junit.xml'], { cwd: f.cwd, ...f.io }), 1);
    const xml = readFileSync(path.join(f.cwd, 'junit.xml'), 'utf8');
    assert.match(xml, /failures="1"/);
    assert.match(xml, /<failure message="exit code 7" type="verification-failure"/);
    assert.doesNotMatch(xml, /private-output/);
  } finally { f.cleanup(); }
});

test('verify JUnit output refuses symlink targets and dry-run report requests', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'junit-safe-fixture', scripts: { test: 'node -e "process.exit(0)"' },
    }));
    const target = path.join(f.cwd, 'outside.xml');
    writeFileSync(target, 'keep-me');
    symlinkSync(target, path.join(f.cwd, 'linked.xml'));
    assert.equal(await main(['verify', '.', '--profile', 'quick', '--junit', 'linked.xml'], { cwd: f.cwd, ...f.io }), 2);
    assert.equal(readFileSync(target, 'utf8'), 'keep-me');
    assert.equal(await main(['verify', '.', '--dry-run', '--junit', 'preview.xml'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /cannot be combined with --dry-run/);
  } finally { f.cleanup(); }
});

test('guard is default-deny, supports explicit allow, and explicit deny wins', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    assert.equal(await main(['guard', 'check', '--tool', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 1);
    assert.equal(await main(['guard', 'allow', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(await main(['guard', 'check', '--tool', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(await main(['guard', 'deny', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(await main(['guard', 'check', '--tool', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 1);
  } finally { f.cleanup(); }
});

test('guard explains wildcard rules while explicit deny overrides allow', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    assert.equal(await main(['guard', 'allow', 'filesystem.*'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(await main(['guard', 'deny', 'filesystem.secret*'], { cwd: f.cwd, ...f.io }), 0);
    f.out.value = '';
    assert.equal(await main(['guard', 'explain', '--tool', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 0);
    const allowed = JSON.parse(f.out.value.trim());
    assert.equal(allowed.decision, 'allow');
    assert.equal(allowed.matchedRule, 'filesystem.*');
    f.out.value = '';
    assert.equal(await main(['guard', 'explain', '--tool', 'filesystem.secret.read'], { cwd: f.cwd, ...f.io }), 0);
    const denied = JSON.parse(f.out.value.trim());
    assert.equal(denied.decision, 'deny');
    assert.equal(denied.reason, 'explicit-deny');
  } finally { f.cleanup(); }
});

test('hook verifier validates raw payload bytes with HMAC-SHA256', async () => {
  const f = fixture();
  try {
    const payload = Buffer.from('{"action":"opened"}', 'utf8');
    writeFileSync(path.join(f.cwd, 'event.json'), payload);
    const secret = 'a-test-secret-that-is-long-enough';
    const signature = createHmac('sha256', secret).update(payload).digest('hex');
    const env = { FORGE_TEST_SECRET: secret };
    assert.equal(await main(['hooks', 'verify', 'event.json', '--secret-env', 'FORGE_TEST_SECRET', '--signature', `sha256=${signature}`], { cwd: f.cwd, env, ...f.io }), 0);
    assert.equal(await main(['hooks', 'verify', 'event.json', '--secret-env', 'FORGE_TEST_SECRET', '--signature', '0'.repeat(64)], { cwd: f.cwd, env, ...f.io }), 1);
  } finally { f.cleanup(); }
});

test('verify runs only supported scripts and records a trace without storing output', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    f.out.value = '';
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({ name: 'fixture', private: true, scripts: { test: 'node -e "process.exit(0)"' } }));
    assert.equal(await main(['verify', '.', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.status, 'passed');
    assert.match(report.correlationId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(report.checks.map((check) => check.name), ['node:test']);
    const eventLines = readFileSync(path.join(f.cwd, '.forge/events.jsonl'), 'utf8').trim().split('\n');
    const event = JSON.parse(eventLines.at(-1));
    assert.equal(event.type, 'verification');
    assert.equal(event.correlationId, report.correlationId);
    assert.equal(eventLines.at(-1).includes('process.exit'), false);
  } finally { f.cleanup(); }
});

test('trace list filters by event type and exports JSON or RFC-style CSV', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    await main(['guard', 'check', '--tool', 'network.fetch'], { cwd: f.cwd, ...f.io });
    await main(['guard', 'allow', 'filesystem.read'], { cwd: f.cwd, ...f.io });
    f.out.value = '';
    assert.equal(await main(['trace', 'list', '--type', 'guard-decision', '--format', 'json'], { cwd: f.cwd, ...f.io }), 0);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.count, 1);
    assert.equal(report.totalMatches, 1);
    assert.equal(report.events[0].type, 'guard-decision');
    assert.equal(typeof report.events[0].correlationId, 'string');
    f.out.value = '';
    assert.equal(await main(['trace', 'list', '--type', 'policy-update', '--format', 'csv'], { cwd: f.cwd, ...f.io }), 0);
    const rows = f.out.value.trim().split('\n');
    assert.match(rows[0], /timestamp,id,correlationId,type,status/);
    assert.equal(rows.length, 2);
    assert.match(rows[1], /policy-update,updated/);
  } finally { f.cleanup(); }
});

test('trace filters reject malformed dates and formats', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['trace', 'list', '--since', 'not-a-date'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /valid ISO date\/time/);
    f.err.value = '';
    assert.equal(await main(['trace', 'list', '--format', 'html'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /table, json or csv/);
  } finally { f.cleanup(); }
});

test('trace prune keeps the configured newest evidence count and reports totals', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    for (let index = 0; index < 7; index += 1) {
      await main(['guard', 'check', '--tool', 'network.fetch'], { cwd: f.cwd, ...f.io });
    }
    f.out.value = '';
    assert.equal(await main(['trace', 'prune', '--keep', '3', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.removed, 4);
    assert.equal(result.retained, 3);
    assert.equal(result.total, 7);
    f.out.value = '';
    assert.equal(await main(['trace', 'list', '--format', 'json'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(JSON.parse(f.out.value.trim()).count, 3);
  } finally { f.cleanup(); }
});

test('trace prune validates retention limits', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    assert.equal(await main(['trace', 'prune', '--keep', '0'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /--keep must be an integer/);
  } finally { f.cleanup(); }
});

test('inspect returns an actionable repository-readiness report without executing project scripts', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'sample-project',
      version: '1.0.0',
      description: 'A fixture for the repository inspector',
      license: 'MIT',
      bin: { sample: './bin/sample.js' },
      scripts: { test: 'node -e "process.exit(1)"' },
    }));
    writeFileSync(path.join(f.cwd, 'README.md'), '# Sample project\\n');
    assert.equal(await main(['inspect', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.command, 'inspect');
    assert.equal(report.summary.fail, 0);
    assert.ok(report.summary.warn > 0);
    assert.ok(report.checks.some((check) => check.name === 'Security policy' && check.status === 'warn'));
  } finally { f.cleanup(); }
});

test('doctor identifies Java and TypeScript project manifests', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'pom.xml'), '<project/>');
    writeFileSync(path.join(f.cwd, 'build.gradle.kts'), 'plugins {}');
    writeFileSync(path.join(f.cwd, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }));
    writeFileSync(path.join(f.cwd, 'composer.json'), '{}');
    writeFileSync(path.join(f.cwd, 'Package.swift'), 'let package = Package(name: "Fixture")');
    writeFileSync(path.join(f.cwd, 'CMakeLists.txt'), 'project(Fixture)');
    writeFileSync(path.join(f.cwd, 'Makefile'), 'all:\n\ttrue\n');
    writeFileSync(path.join(f.cwd, 'build.zig'), 'pub fn build(b: *std.Build) void {}');
    assert.equal(await main(['doctor', '--json'], {
      cwd: f.cwd, nodeVersion: '24.0.0', ...f.io,
    }), 0);
    const report = JSON.parse(f.out.value.trim());
    const project = report.checks.find((check) => check.name === 'Project');
    assert.match(project.detail, /Java\/Maven/);
    assert.match(project.detail, /Java\/Gradle/);
    assert.match(project.detail, /TypeScript/);
    assert.ok(report.toolchains.some((toolchain) => toolchain.name === 'Java JDK'));
    assert.ok(report.toolchains.some((toolchain) => toolchain.name === 'Ruby'));
    assert.ok(report.toolchains.some((toolchain) => toolchain.name === 'PHP'));
    assert.ok(report.toolchains.some((toolchain) => toolchain.name === 'C/C++'));
    assert.ok(report.toolchains.some((toolchain) => toolchain.name === 'Swift'));
    assert.ok(report.toolchains.some((toolchain) => toolchain.name === 'Kotlin'));
  } finally { f.cleanup(); }
});

test('doctor refuses a symbolic-link configuration file where O_NOFOLLOW is supported', async (context) => {
  const { constants, renameSync, symlinkSync } = await import('node:fs');
  if (!constants.O_NOFOLLOW) return context.skip('O_NOFOLLOW is unavailable on this platform');
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    const config = path.join(f.cwd, '.forge', 'config.json');
    const backup = path.join(f.cwd, '.forge', 'config.original.json');
    const external = path.join(f.cwd, 'external-config.json');
    renameSync(config, backup);
    writeFileSync(external, JSON.stringify({ version: 2, project: 'external' }));
    symlinkSync(external, config);
    f.out.value = '';
    assert.equal(await main(['doctor', '--json'], { cwd: f.cwd, ...f.io }), 1);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.checks.find((item) => item.name === 'FORGE configuration').status, 'invalid');
  } finally { f.cleanup(); }
});

test('deep inspection checks workflow permissions action pins and container hygiene', async () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.cwd, '.github', 'workflows'), { recursive: true });
    mkdirSync(path.join(f.cwd, 'e2e'), { recursive: true });
    writeFileSync(path.join(f.cwd, '.github', 'workflows', 'ci.yml'), [
      'name: CI',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  test:',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '      - run: npx playwright test',
    ].join('\n'));
    writeFileSync(path.join(f.cwd, '.github', 'dependabot.yml'), 'version: 2\n');
    writeFileSync(path.join(f.cwd, 'e2e', 'python_adapter_test.py'), 'print("integration")\n');
    writeFileSync(path.join(f.cwd, 'Dockerfile'), 'FROM node:24-alpine\nUSER node\n');
    writeFileSync(path.join(f.cwd, '.dockerignore'), '.git\n.env\n.env.*\n');
    assert.equal(await main(['inspect', '--deep', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const report = JSON.parse(f.out.value.trim());
    const check = (name) => report.checks.find((item) => item.name === name);
    assert.equal(check('Workflow least-privilege permissions').status, 'pass');
    assert.equal(check('Immutable GitHub Action references').status, 'warn');
    assert.equal(check('Browser end-to-end coverage').status, 'pass');
    assert.equal(check('Python adapter integration').status, 'pass');
    assert.equal(check('Container non-root execution').status, 'pass');
    assert.equal(check('Container build context hygiene').status, 'pass');
    assert.equal(check('Automated dependency updates').status, 'pass');
  } finally { f.cleanup(); }
});

test('deep inspection warns when Dockerfile runs as root and workflows omit permissions', async () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.cwd, '.github', 'workflows'), { recursive: true });
    writeFileSync(path.join(f.cwd, '.github', 'workflows', 'ci.yml'), 'name: CI\njobs: {}\n');
    writeFileSync(path.join(f.cwd, 'Dockerfile'), 'FROM node:24-alpine\nUSER root:root\n');
    assert.equal(await main(['inspect', '--deep', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.checks.find((item) => item.name === 'Workflow least-privilege permissions').status, 'warn');
    assert.equal(report.checks.find((item) => item.name === 'Container non-root execution').status, 'warn');
  } finally { f.cleanup(); }
});

test('doctor rejects Node.js versions below the supported minimum', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['doctor', '--json'], { cwd: f.cwd, nodeVersion: '20.11.0', ...f.io }), 1);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.ok, false);
    assert.match(report.checks[0].detail, /requires >=22[.]14[.]0/);
  } finally { f.cleanup(); }
});

test('doctor reports optional language and container toolchains without making them mandatory', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['doctor', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const report = JSON.parse(f.out.value.trim());
    const toolchainNames = report.toolchains.map((item) => item.name);
    for (const name of ['Python', 'Go', 'Rust', 'Docker']) assert.ok(toolchainNames.includes(name), name + ' probe missing');
    assert.equal(new Set(toolchainNames).size, toolchainNames.length);
    assert.ok(report.toolchains.every((item) => ['ok', 'missing'].includes(item.status)));
    assert.ok(report.checks.some((item) => item.name === 'Git'));
  } finally { f.cleanup(); }
});

test('trace limit is validated', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['trace', 'list', '--limit', '0'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /between 1 and 500/);
  } finally { f.cleanup(); }
});

test('GUI overview reports project, policy rules, configuration and latest verification without writes', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'gui-fixture', version: '0.2.0', scripts: { test: 'node --test' },
    }));
    mkdirSync(path.join(f.cwd, '.forge'), { recursive: true });
    writeFileSync(path.join(f.cwd, '.forge', 'policy.json'), JSON.stringify({
      version: 2, default: 'deny', allow: ['filesystem.read', 'network.lookup'], deny: ['filesystem.secret*'],
    }));
    writeFileSync(path.join(f.cwd, '.forge', 'config.json'), JSON.stringify({
      version: 2, verification: { profile: 'release' }, retention: { maxEvents: 1200 },
    }));
    writeFileSync(path.join(f.cwd, '.forge', 'events.jsonl'), JSON.stringify({
      id: 'verification-1',
      correlationId: 'correlation-1',
      timestamp: '2026-11-28T00:00:00.000Z',
      type: 'verification',
      status: 'passed',
      profile: 'release',
      checks: [{ name: 'node:test', status: 'passed' }, { name: 'node:lint', status: 'passed' }],
    }) + '\n');
    const overview = getGuiOverview(f.cwd);
    assert.equal(overview.project.name, 'gui-fixture');
    assert.equal(overview.project.version, '0.2.0');
    assert.equal(overview.policy.default, 'deny');
    assert.deepEqual(overview.policy.allow, ['filesystem.read', 'network.lookup']);
    assert.deepEqual(overview.policy.deny, ['filesystem.secret*']);
    assert.equal(overview.configuration.verificationProfile, 'release');
    assert.equal(overview.configuration.maxEvents, 1200);
    assert.equal(overview.verification.status, 'passed');
    assert.equal(overview.verification.total, 2);
    assert.equal(overview.verification.passed, 2);
    assert.equal(overview.activity[0].correlationId, 'correlation-1');
    assert.equal(overview.capabilities.scriptCount, 1);
    assert.equal(overview.readiness.pass + overview.readiness.warn, overview.readiness.total);
  } finally { f.cleanup(); }
});

test('GUI is loopback-only, requires a local account and protects authenticated workspace APIs', async () => {
  const f = fixture();
  writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
    name: 'gui-plan-fixture',
    scripts: { lint: 'eslint .', test: 'node --test', audit: 'npm audit' },
  }));
  mkdirSync(path.join(f.cwd, '.forge'), { recursive: true });
  writeFileSync(path.join(f.cwd, '.forge', 'policy.json'), JSON.stringify({
    version: 2, default: 'deny', allow: ['filesystem.*'], deny: ['filesystem.secret*'],
  }));
  const server = createGuiServer(f.cwd, { stateDirectory: path.join(f.cwd, '.forge-test-auth') });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    const baseUrl = 'http://127.0.0.1:' + port;
    const setup = await fetch(baseUrl + '/api/auth/setup', {
      method: 'POST',
      headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'forge-gui-test',
        displayName: 'FORGE GUI Test',
        password: 'forge-gui-integration-password',
        confirmPassword: 'forge-gui-integration-password',
        settings: { workspacePath: f.cwd, sessionTimeoutMinutes: 60 },
      }),
    });
    assert.equal(setup.status, 201);
    const cookie = String(setup.headers.get('set-cookie') || '').split(';', 1)[0];
    const apiFetch = (route, options = {}) => fetch(baseUrl + route, {
      ...options,
      headers: {
        ...(options.headers || {}),
        Cookie: cookie,
        ...(options.method && options.method !== 'GET' ? { Origin: baseUrl } : {}),
      },
    });
    const anonymous = await fetch(baseUrl + '/api/overview');
    assert.equal(anonymous.status, 401);
    const page = await fetch(baseUrl);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /FORGE Control Center/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    const response = await apiFetch('/api/overview');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).project.name, 'gui-plan-fixture');
    const planResponse = await apiFetch('/api/plan?profile=release');
    assert.equal(planResponse.status, 200);
    const plan = await planResponse.json();
    assert.equal(plan.dryRun, true);
    assert.equal(plan.profile, 'release');
    assert.deepEqual(plan.checks.map((check) => check.name), ['node:lint', 'node:test', 'node:audit']);
    const selectedPlanResponse = await apiFetch('/api/plan?profile=quick&timeout=60&only=node:test');
    assert.equal(selectedPlanResponse.status, 200);
    const selectedPlan = await selectedPlanResponse.json();
    assert.equal(selectedPlan.timeoutSeconds, 60);
    assert.deepEqual(selectedPlan.selectedChecks, ['node:test']);
    assert.deepEqual(selectedPlan.checks.map((check) => check.name), ['node:test']);
    assert.equal(selectedPlan.checks[0].timeoutMs, 60000);
    assert.match(selectedPlan.executeCommand, /--timeout 60 --only node:test/);
    const retryPlanResponse = await apiFetch('/api/plan?profile=quick&retries=2');
    assert.equal(retryPlanResponse.status, 200);
    const retryPlan = await retryPlanResponse.json();
    assert.equal(retryPlan.retries, 2);
    assert.equal(retryPlan.checks[0].retryBudget, 2);
    assert.match(retryPlan.executeCommand, /--retries 2/);
    const invalidRetryPlan = await apiFetch('/api/plan?retries=4');
    assert.equal(invalidRetryPlan.status, 400);
    assert.match((await invalidRetryPlan.json()).error, /retries must be an integer/);
    const invalidTimeoutPlan = await apiFetch('/api/plan?timeout=0');
    assert.equal(invalidTimeoutPlan.status, 400);
    assert.match((await invalidTimeoutPlan.json()).error, /timeout must be an integer/);
    const unknownCheckPlan = await apiFetch('/api/plan?only=node:missing');
    assert.equal(unknownCheckPlan.status, 400);
    assert.match((await unknownCheckPlan.json()).error, /unknown check/);
    const invalidPlan = await apiFetch('/api/plan?profile=unsafe');
    assert.equal(invalidPlan.status, 400);
    assert.match((await invalidPlan.json()).error, /quick, standard, release/);
    const allowedTool = await apiFetch('/api/policy/evaluate?tool=filesystem.read');
    assert.equal(allowedTool.status, 200);
    const allowedDecision = await allowedTool.json();
    assert.equal(allowedDecision.decision, 'allow');
    assert.equal(allowedDecision.matchedRule, 'filesystem.*');
    assert.equal(allowedDecision.readOnly, true);
    const deniedTool = await apiFetch('/api/policy/evaluate?tool=filesystem.secret.read');
    assert.equal(deniedTool.status, 200);
    assert.equal((await deniedTool.json()).reason, 'explicit-deny');
    const invalidTool = await apiFetch('/api/policy/evaluate?tool=../secret');
    assert.equal(invalidTool.status, 400);
    assert.match((await invalidTool.json()).error, /valid tool identifier/);
    assert.equal(await import('node:fs').then(({ existsSync }) => existsSync(path.join(f.cwd, '.forge', 'events.jsonl'))), false);
    const mutation = await apiFetch('/api/overview', { method: 'POST' });
    assert.equal(mutation.status, 405);
    const badHost = await new Promise((resolve, reject) => {
      const request = httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/overview',
        headers: { host: 'attacker.example:' + port },
      }, (response) => {
        response.resume();
        response.once('end', () => resolve(response.statusCode));
      });
      request.once('error', reject);
      request.end();
    });
    assert.equal(badHost, 421);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    f.cleanup();
  }
});

test('GUI command validates its port before starting a server', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['gui', '--port', 'not-a-port'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /--port must be an integer/);
  } finally { f.cleanup(); }
});

test('timestamped webhook signatures enforce freshness and persistent replay protection', async () => {
  const f = fixture();
  try {
    const payload = Buffer.from('{"event":"push"}', 'utf8');
    writeFileSync(path.join(f.cwd, 'timestamped.json'), payload);
    const secret = 'a-test-secret-that-is-long-enough';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret).update(`${timestamp}.`).update(payload).digest('hex');
    const args = ['hooks', 'verify', 'timestamped.json', '--secret-env', 'FORGE_TEST_SECRET',
      '--signature', `sha256=${signature}`, '--timestamp', timestamp, '--tolerance-seconds', '300', '--json'];
    const env = { FORGE_TEST_SECRET: secret };
    assert.equal(await main(args, { cwd: f.cwd, env, ...f.io }), 0);
    const first = JSON.parse(f.out.value.trim());
    assert.equal(first.valid, true);
    assert.equal(first.replayProtected, true);
    assert.equal(first.algorithm, 'hmac-sha256-timestamped');
    f.out.value = '';
    assert.equal(await main(args, { cwd: f.cwd, env, ...f.io }), 1);
    const second = JSON.parse(f.out.value.trim());
    assert.equal(second.valid, false);
    assert.equal(second.reason, 'replay');
    f.out.value = '';
    const oldTimestamp = String(Math.floor(Date.now() / 1000) - 600);
    const oldSignature = createHmac('sha256', secret).update(`${oldTimestamp}.`).update(payload).digest('hex');
    const staleArgs = ['hooks', 'verify', 'timestamped.json', '--secret-env', 'FORGE_TEST_SECRET',
      '--signature', oldSignature, '--timestamp', oldTimestamp, '--tolerance-seconds', '300', '--json'];
    assert.equal(await main(staleArgs, { cwd: f.cwd, env, ...f.io }), 1);
    assert.equal(JSON.parse(f.out.value.trim()).reason, 'timestamp-outside-window');
  } finally { f.cleanup(); }
});

test('timestamp tolerance requires a signed timestamp and stays within one day', async () => {
  const f = fixture();
  try {
    const env = { FORGE_TEST_SECRET: 'a-test-secret-that-is-long-enough' };
    assert.equal(await main(['hooks', 'verify', 'missing.json', '--secret-env', 'FORGE_TEST_SECRET',
      '--signature', '0'.repeat(64), '--tolerance-seconds', '300'], { cwd: f.cwd, env, ...f.io }), 2);
    assert.match(f.err.value, /requires --timestamp/);
    f.err.value = '';
    assert.equal(await main(['hooks', 'verify', 'missing.json', '--secret-env', 'FORGE_TEST_SECRET',
      '--signature', '0'.repeat(64), '--timestamp', '1700000000', '--tolerance-seconds', '86401'], { cwd: f.cwd, env, ...f.io }), 2);
    assert.match(f.err.value, /between 1 and 86400/);
  } finally { f.cleanup(); }
});

test('webhook verifier rejects symbolic links when O_NOFOLLOW is supported', async (context) => {
  const { constants, symlinkSync } = await import('node:fs');
  if (!constants.O_NOFOLLOW) return context.skip('O_NOFOLLOW is unavailable on this platform');
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'real.json'), '{"ok":true}');
    symlinkSync(path.join(f.cwd, 'real.json'), path.join(f.cwd, 'linked.json'));
    const secret = 'a-test-secret-that-is-long-enough';
    const signature = createHmac('sha256', secret).update('{"ok":true}').digest('hex');
    assert.equal(await main(['hooks', 'verify', 'linked.json', '--secret-env', 'FORGE_TEST_SECRET', '--signature', signature], {
      cwd: f.cwd, env: { FORGE_TEST_SECRET: secret }, ...f.io,
    }), 2);
    assert.match(f.err.value, /symbolic link/);
  } finally { f.cleanup(); }
});


test('container verify CLI checks the immutable digest and records a successful result', async () => {
  const f = fixture();
  try {
    const image = 'ghcr.io/netcore-technologies/forge';
    const digest = 'sha256:' + 'a'.repeat(64);
    const reference = image + '@' + digest;
    const identity = 'https://github.com/NetCore-Technologies/FORGE/.github/workflows/container-publish.yml@refs/heads/latest/development';
    const payload = [{
      Critical: {
        Identity: { 'docker-reference': '' },
        Image: { 'Docker-manifest-digest': digest },
        Type: 'cosign container image signature',
      },
      Optional: {},
    }];
    const runner = (command, args, options) => {
      assert.equal(command, 'cosign');
      assert.equal(args.at(-1), reference);
      assert.equal(options.shell, false);
      return { status: 0, stdout: JSON.stringify(payload), stderr: '' };
    };
    const code = await main(['container', 'verify', reference, '--identity', identity, '--json'], {
      cwd: f.cwd, ...f.io, containerSignatureRunner: runner,
    });
    assert.equal(code, 0);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.ok, true);
    assert.equal(report.digest, digest);
    assert.match(readFileSync(path.join(f.cwd, '.forge/events.jsonl'), 'utf8'), /container-signature-verification/);
  } finally { f.cleanup(); }
});

test('container verify CLI returns failure and records a rejected signature', async () => {
  const f = fixture();
  try {
    const reference = 'ghcr.io/netcore-technologies/forge@sha256:' + 'b'.repeat(64);
    const identity = 'https://github.com/NetCore-Technologies/FORGE/.github/workflows/container-publish.yml@refs/heads/latest/development';
    const code = await main(['container', 'verify', reference, '--identity', identity, '--json'], {
      cwd: f.cwd,
      ...f.io,
      containerSignatureRunner: () => ({ status: 1, stderr: 'no signatures found' }),
    });
    assert.equal(code, 1);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.ok, false);
    assert.match(report.error, /no signatures found/);
    assert.match(readFileSync(path.join(f.cwd, '.forge/events.jsonl'), 'utf8'), /"status":"failed"/);
  } finally { f.cleanup(); }
});


test('container manifest CLI validates required platforms and records success', async () => {
  const f = fixture();
  try {
    const reference = 'ghcr.io/netcore-technologies/forge@sha256:' + 'a'.repeat(64);
    const manifest = {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      manifests: [
        { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: 'sha256:' + 'b'.repeat(64), platform: { os: 'linux', architecture: 'amd64' } },
        { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: 'sha256:' + 'c'.repeat(64), platform: { os: 'linux', architecture: 'arm64' } },
      ],
    };
    const runner = (command, args, options) => {
      assert.equal(command, 'docker');
      assert.deepEqual(args, ['buildx', 'imagetools', 'inspect', '--raw', reference]);
      assert.equal(options.shell, false);
      return { status: 0, stdout: JSON.stringify(manifest) };
    };
    const code = await main(['container', 'manifest', 'verify', reference, '--json'], {
      cwd: f.cwd, ...f.io, containerManifestRunner: runner,
    });
    assert.equal(code, 0);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.ok, true);
    assert.deepEqual(report.verifiedPlatforms, ['linux/amd64', 'linux/arm64']);
    assert.match(readFileSync(path.join(f.cwd, '.forge/events.jsonl'), 'utf8'), /container-manifest-verification/);
  } finally { f.cleanup(); }
});

test('container manifest CLI fails closed when a platform is missing', async () => {
  const f = fixture();
  try {
    const reference = 'ghcr.io/netcore-technologies/forge@sha256:' + 'a'.repeat(64);
    const manifest = {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      manifests: [
        { mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: 'sha256:' + 'b'.repeat(64), platform: { os: 'linux', architecture: 'amd64' } },
      ],
    };
    const code = await main(['container', 'manifest', 'verify', reference, '--json'], {
      cwd: f.cwd,
      ...f.io,
      containerManifestRunner: () => ({ status: 0, stdout: JSON.stringify(manifest) }),
    });
    assert.equal(code, 1);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.ok, false);
    assert.match(report.error, /linux\/arm64/);
  } finally { f.cleanup(); }
});

test('verify and execution engine CLI expose bounded concurrency settings', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'parallel-cli-fixture',
      version: '1.0.0',
      scripts: {
        lint: 'node -e "setTimeout(() => process.exit(0), 35)"',
        test: 'node -e "setTimeout(() => process.exit(0), 35)"',
      },
    }));
    assert.equal(await main([
      'verify', '.', '--profile', 'quick', '--concurrency', '3', '--dry-run', '--json',
    ], { cwd: f.cwd, ...f.io }), 0);
    const verifyPlan = JSON.parse(f.out.value.trim());
    assert.equal(verifyPlan.concurrency, 3);
    assert.equal(verifyPlan.dryRun, true);

    f.out.value = '';
    f.err.value = '';
    assert.equal(await main([
      'engine', 'plan', '.', '--profile', 'quick', '--concurrency', '4', '--json',
    ], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(JSON.parse(f.out.value.trim()).concurrency, 4);

    f.out.value = '';
    f.err.value = '';
    assert.equal(await main([
      'engine', 'run', '.', '--profile', 'quick', '--concurrency', '2', '--json',
    ], { cwd: f.cwd, ...f.io }), 0);
    const execution = JSON.parse(f.out.value.trim());
    assert.equal(execution.status, 'passed');
    assert.equal(execution.checks.length, 2);

    f.out.value = '';
    f.err.value = '';
    assert.equal(await main([
      'engine', 'plan', '.', '--concurrency', '9', '--json',
    ], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /concurrency must be between 1 and 8/);
  } finally {
    f.cleanup();
  }
});

test('saved CLI execution profiles retain their validated worker limit when run', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'saved-parallel-cli-fixture',
      version: '1.0.0',
      scripts: { test: 'node -e "process.exit(0)"' },
    }));
    assert.equal(await main([
      'profiles', 'save', 'parallel-checks', '.', '--profile', 'quick',
      '--concurrency', '3', '--only', 'node:test', '--json',
    ], { cwd: f.cwd, ...f.io }), 0);
    const saved = JSON.parse(f.out.value.trim()).profile;
    assert.equal(saved.concurrency, 3);

    f.out.value = '';
    f.err.value = '';
    assert.equal(await main([
      'profiles', 'run', 'parallel-checks', '.', '--json',
    ], { cwd: f.cwd, ...f.io }), 0);
    const run = JSON.parse(f.out.value.trim()).execution;
    assert.equal(run.status, 'passed');
    assert.equal(run.concurrency, 3);

    f.out.value = '';
    f.err.value = '';
    assert.equal(await main(['profiles', 'list', '.', '--json'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(JSON.parse(f.out.value.trim()).profiles[0].concurrency, 3);
  } finally {
    f.cleanup();
  }
});
