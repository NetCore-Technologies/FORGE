import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApprovalReceipt } from '../src/approval.js';
import {
  compareExecutionTraces, createDeploymentPlan, evaluateExecution, inferExecutionPlan,
  listExecutionTraces, readExecutionTrace, runExecutionEngine,
} from '../src/engine/index.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-engine-'));
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('engine infers project-native checks and exposes explicit pipeline stages', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'engine-inference-fixture',
      version: '1.0.0',
      scripts: { lint: 'node -e "process.exit(0)"', test: 'node --test' },
    }));
    const plan = inferExecutionPlan(f.root, { profile: 'quick', timeoutSeconds: 20, retries: 1, concurrency: 3 });
    assert.equal(plan.engine, 'FORGE Execution Engine');
    assert.equal(plan.concurrency, 3);
    assert.deepEqual(plan.stages.map((stage) => stage.id),
      ['discover', 'infer', 'pre-hooks', 'execute', 'post-hooks', 'evaluate', 'trace', 'deploy']);
    assert.deepEqual(plan.checks.map((step) => step.name), ['node:lint', 'node:test']);
    assert.ok(plan.checks.every((step) => step.timeoutMs === 20_000 && step.retryBudget === 1));
    assert.throws(() => inferExecutionPlan(f.root, { only: 'python:tests' }), /not in the inferred plan/);
  } finally {
    f.cleanup();
  }
});

test('execution engine runs real local processes, evaluates gates and persists a correlated trace', async () => {
  const f = fixture();
  try {
    const result = await runExecutionEngine({
      projectRoot: f.root,
      source: 'unit-test',
      timeoutMs: 5000,
      retries: 0,
      concurrency: 2,
      steps: [{
        adapter: 'node',
        name: 'fixture:pass',
        command: process.execPath,
        args: ['-e', 'process.exit(0)'],
        timeoutMs: 5000,
      }],
    });
    assert.equal(result.status, 'passed');
    assert.equal(result.traceId, result.id);
    assert.equal(result.concurrency, 2);
    assert.equal(result.evaluation.verdict, 'passed');
    assert.equal(result.evaluation.qualityGate, true);
    assert.equal(result.evaluation.score, 100);
    assert.equal(result.evaluation.counts.total, 1);
    assert.equal(result.evidenceSaved, true);

    const trace = readExecutionTrace(f.root, result.traceId);
    assert.equal(trace.status, 'passed');
    assert.equal(trace.evaluation.score, 100);
    assert.ok(trace.events.some((event) => event.type === 'verification.check.started'));
    assert.ok(trace.events.some((event) => event.type === 'engine.evaluation.completed'));
    assert.ok(trace.events.some((event) => event.type === 'engine.run.completed'));
    assert.ok(trace.events.every((event, index) => event.sequence === index + 1));

    const listed = listExecutionTraces(f.root, 10);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].traceId, result.traceId);
    const evidence = readFileSync(path.join(f.root, '.forge', 'events.jsonl'), 'utf8')
      .trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].correlationId, result.traceId);
    assert.equal(evidence[0].evaluation.qualityGate, true);
  } finally {
    f.cleanup();
  }
});



test('workspace approval policy blocks execution until an explicit receipt is provided', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'engine-approval-fixture',
      version: '1.0.0',
      scripts: { test: `node -e "require('node:fs').writeFileSync('should-not-run.marker','ran')"` },
      forge: { verification: { requireApproval: true } },
    }));
    const plan = inferExecutionPlan(f.root, { profile: 'quick' });
    assert.equal(plan.approvalRequired, true);
    await assert.rejects(
      () => runExecutionEngine({ projectRoot: f.root, profile: 'quick', source: 'approval-test' }),
      /requires an explicit manual approval/,
    );
    assert.throws(() => readFileSync(path.join(f.root, 'should-not-run.marker'), 'utf8'), { code: 'ENOENT' });
    const receipt = createApprovalReceipt({
      actor: 'forge-test-owner',
      method: 'cli-flag',
      scope: 'verification-run',
    });
    const result = await runExecutionEngine({
      projectRoot: f.root,
      profile: 'quick',
      source: 'approval-test',
      approval: receipt,
    });
    assert.equal(result.status, 'passed', JSON.stringify(result));
    assert.equal(result.approval.actor, 'forge-test-owner');
    assert.equal(result.approval.method, 'cli-flag');
    const trace = readExecutionTrace(f.root, result.traceId);
    assert.ok(trace.events.some((event) => event.type === 'engine.approval.granted' && event.actor === 'forge-test-owner'));
    assert.ok(trace.events.some((event) => event.type === 'verification.approval.granted' && event.method === 'cli-flag'));
    const evidence = JSON.parse(readFileSync(path.join(f.root, '.forge', 'events.jsonl'), 'utf8').trim());
    assert.equal(evidence.approval.actor, 'forge-test-owner');
    assert.equal(evidence.approval.scope, 'verification-run');
  } finally {
    f.cleanup();
  }
});

test('execution engine runs pre and post package-script hooks in order and traces the lifecycle', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'engine-hook-fixture',
      version: '1.0.0',
      scripts: {
        test: 'node -e "const fs=require(\'node:fs\');process.exit(fs.existsSync(\'pre.marker\')?0:1)"',
        prepare: 'node -e "require(\'node:fs\').writeFileSync(\'pre.marker\',\'ready\')"',
        cleanup: 'node -e "require(\'node:fs\').writeFileSync(\'post.marker\',\'done\')"',
      },
      forge: {
        hooks: {
          preVerification: ['prepare'],
          postVerification: ['cleanup'],
        },
      },
    }));
    const result = await runExecutionEngine({
      projectRoot: f.root,
      profile: 'quick',
      timeoutSeconds: 30,
      retries: 0,
      concurrency: 2,
      source: 'hook-test',
    });
    assert.equal(result.status, 'passed', JSON.stringify(result));
    assert.deepEqual(result.checks.map((check) => check.name), [
      'hook:preVerification:prepare',
      'node:test',
      'hook:postVerification:cleanup',
    ]);
    assert.ok(result.checks.every((check) => check.status === 'passed'));
    assert.equal(readFileSync(path.join(f.root, 'pre.marker'), 'utf8'), 'ready');
    assert.equal(readFileSync(path.join(f.root, 'post.marker'), 'utf8'), 'done');
    const trace = readExecutionTrace(f.root, result.traceId);
    const completed = trace.events
      .filter((event) => event.type === 'verification.check.completed')
      .map((event) => event.data.name);
    assert.deepEqual(completed, result.checks.map((check) => check.name));
    const preStage = trace.events.findIndex((event) => (
      event.type === 'engine.stage.completed' && event.data.stage === 'pre-hooks'
    ));
    const checkStarted = trace.events.findIndex((event) => (
      event.type === 'verification.check.started' && event.data.name === 'node:test'
    ));
    const postStage = trace.events.findIndex((event) => (
      event.type === 'engine.stage.completed' && event.data.stage === 'post-hooks'
    ));
    assert.ok(preStage >= 0 && preStage < checkStarted);
    assert.ok(postStage > checkStarted);
  } finally {
    f.cleanup();
  }
});


test('engine scoring distinguishes failed, skipped and empty evaluations', () => {
  const evaluation = evaluateExecution([
    { status: 'passed' },
    { status: 'failed' },
    { status: 'skipped' },
  ]);
  assert.equal(evaluation.verdict, 'failed');
  assert.equal(evaluation.score, 33);
  assert.equal(evaluation.qualityGate, false);
  assert.deepEqual(evaluation.counts, {
    total: 3, passed: 1, failed: 1, errors: 0, cancelled: 0, skipped: 1,
  });
  const empty = evaluateExecution([]);
  assert.equal(empty.verdict, 'passed');
  assert.equal(empty.qualityGate, false);
  assert.equal(empty.score, 0);
});

test('deployment planning is a preflight and never claims to publish', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'deployment-fixture',
      version: '1.2.3',
      bin: { forge: './bin/forge.js' },
      engines: { node: '>=22.14.0' },
    }));
    const plan = createDeploymentPlan(f.root);
    assert.equal(plan.mode, 'preflight-only');
    assert.equal(plan.publishPerformed, false);
    assert.equal(plan.releaseVersion, '1.2.3');
    assert.equal(plan.ready, false);
    assert.equal(plan.checks.find((check) => check.id === 'apt-key').status, 'pending');
    assert.match(plan.checks.find((check) => check.id === 'apt-key').detail, /FORGE_APT_SIGNING_PRIVATE_KEY/);
    assert.equal(plan.checks.find((check) => check.id === 'approval').status, 'pending');
    assert.deepEqual(plan.targets.map((target) => target.id), ['npm', 'debian', 'oci', 'apt']);
    assert.ok(plan.targets.every((target) => target.mode === 'preflight-only' && target.publishPerformed === false));
    assert.ok(plan.targets.every((target) => target.humanApprovalRequired === true));
    assert.ok(plan.targets.every((target) => ['ready', 'pending', 'blocked'].includes(target.status)));
    assert.ok(plan.targets.find((target) => target.id === 'apt').gates.some((gate) => gate.id === 'apt-key'));
    assert.ok(plan.targets.find((target) => target.id === 'oci').gates.some((gate) => gate.id === 'multi-architecture'));
  } finally {
    f.cleanup();
  }
});

test('trace comparison identifies regressions improvements and added or removed checks', async () => {
  const f = fixture();
  const step = (name, exitCode = 0) => ({
    adapter: 'node',
    name,
    command: process.execPath,
    args: ['-e', 'process.exit(' + exitCode + ')'],
    timeoutMs: 5000,
  });
  try {
    const baseline = await runExecutionEngine({
      projectRoot: f.root,
      source: 'trace-compare-test',
      timeoutMs: 5000,
      steps: [step('fixture:stable'), step('fixture:regresses')],
    });
    const candidate = await runExecutionEngine({
      projectRoot: f.root,
      source: 'trace-compare-test',
      timeoutMs: 5000,
      steps: [step('fixture:stable'), step('fixture:regresses', 1), step('fixture:new')],
    });
    assert.equal(baseline.status, 'passed');
    assert.equal(candidate.status, 'failed');

    const result = compareExecutionTraces(f.root, baseline.traceId, candidate.traceId);
    assert.equal(result.baseline.score, 100);
    assert.equal(result.candidate.score, 67);
    assert.equal(result.scoreDelta, -33);
    assert.equal(result.qualityGateRegressed, true);
    assert.equal(result.statusChanged, true);
    assert.equal(result.summary.regressions, 1);
    assert.equal(result.summary.improvements, 0);
    assert.equal(result.summary.added, 1);
    assert.equal(result.summary.removed, 0);
    assert.equal(result.regressions[0].name, 'fixture:regresses');
    assert.equal(result.regressions[0].previous.status, 'passed');
    assert.equal(result.regressions[0].current.status, 'failed');
    assert.equal(result.added[0].name, 'fixture:new');
    assert.equal(result.unchanged[0].name, 'fixture:stable');
    assert.ok(Number.isFinite(result.durationDeltaMs));

    const allowed = compareExecutionTraces(f.root, baseline.traceId, candidate.traceId, {
      maxRegressions: 1,
      maxScoreDrop: 40,
      maxRuntimeIncreasePercent: 10000,
    });
    assert.equal(allowed.gatePassed, true);
    assert.equal(allowed.thresholdViolations.length, 0);
    assert.equal(allowed.thresholds.maxRegressions, 1);

    assert.throws(() => compareExecutionTraces(f.root, baseline.traceId, candidate.traceId, {
      maxRegressions: -1,
    }), /maxRegressions/);
    assert.throws(() => compareExecutionTraces(f.root, baseline.traceId, candidate.traceId, {
      maxScoreDrop: 101,
    }), /maxScoreDrop/);
    assert.throws(() => compareExecutionTraces(f.root, baseline.traceId, candidate.traceId, {
      maxRuntimeIncreasePercent: 10001,
    }), /maxRuntimeIncreasePercent/);

    const cliOutput = { stdout: { write: (value) => { cliOutput.text += value; } }, stderr: { write: () => {} }, text: '' };
    const cliCode = await (await import('../src/cli.js')).main(
      ['engine', 'compare', baseline.traceId, candidate.traceId, '--json'],
      { cwd: f.root, ...cliOutput }
    );
    assert.equal(cliCode, 1);
    assert.equal(JSON.parse(cliOutput.text).qualityGateRegressed, true);
    cliOutput.text = '';
    const allowedCliCode = await (await import('../src/cli.js')).main([
      'engine', 'compare', baseline.traceId, candidate.traceId,
      '--max-regressions', '1', '--max-score-drop', '40',
      '--max-runtime-increase-percent', '10000', '--json',
    ], { cwd: f.root, ...cliOutput });
    assert.equal(allowedCliCode, 0);
    assert.equal(JSON.parse(cliOutput.text).gatePassed, true);
    assert.throws(() => compareExecutionTraces(f.root, baseline.traceId, baseline.traceId), /different/);
    assert.throws(() => compareExecutionTraces(f.root, 'not-a-trace', candidate.traceId), /UUID/);
  } finally {
    f.cleanup();
  }
});

test('execution engine enforces project-specific worker, timeout and output budgets before spawning', async () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.root, '.forge'));
    writeFileSync(path.join(f.root, '.forge', 'config.json'), JSON.stringify({
      version: 2,
      verification: {
        profile: 'quick',
        resourceBudget: {
          maxConcurrency: 2,
          maxCheckTimeoutSeconds: 30,
          maxOutputBytes: 4096,
          maxChecksPerRun: 1,
        },
      },
      retention: { maxEvents: 5000 },
    }));
    assert.throws(
      () => inferExecutionPlan(f.root, { profile: 'quick', concurrency: 3 }),
      /resource budget of 2 workers/,
    );
    assert.throws(
      () => inferExecutionPlan(f.root, { profile: 'quick', timeoutSeconds: 31 }),
      /resource budget of 30 seconds/,
    );
    await assert.rejects(
      () => runExecutionEngine({
        projectRoot: f.root,
        concurrency: 1,
        steps: [
          { name: 'fixture:first', command: process.execPath, args: ['-e', 'process.exit(0)'], timeoutMs: 1000 },
          { name: 'fixture:second', command: process.execPath, args: ['-e', 'process.exit(0)'], timeoutMs: 1000 },
        ],
      }),
      /budget of 1 checks per run/,
    );
    await assert.rejects(
      () => runExecutionEngine({
        projectRoot: f.root,
        concurrency: 1,
        maxOutputBytes: 8192,
        steps: [{ name: 'fixture:output', command: process.execPath, args: ['-e', 'process.exit(0)'], timeoutMs: 1000 }],
      }),
      /maxOutputBytes must be between/,
    );
    await assert.rejects(
      () => runExecutionEngine({
        projectRoot: f.root,
        concurrency: 1,
        steps: [{ name: 'fixture:long-timeout', command: process.execPath, args: [], timeoutMs: 31_000 }],
      }),
      /positive integer within this project's resource budget/,
    );
    await assert.rejects(
      () => runExecutionEngine({
        projectRoot: f.root,
        concurrency: 1,
        steps: [{ name: 'fixture:zero-timeout', command: process.execPath, args: [], timeoutMs: 0 }],
      }),
      /positive integer within this project's resource budget/,
    );
  } finally {
    f.cleanup();
  }
});


test('deployment dashboard distinguishes wired release controls from per-release approval and execution', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: '@netcore-technologies/forge',
      version: '1.2.3',
      bin: { forge: './bin/forge.js' },
      engines: { node: '>=22.14.0' },
    }));
    const files = [
      '.github/workflows/release-assets.yml',
      '.github/workflows/container-publish.yml',
      'scripts/verify-container-manifest.js',
      'scripts/check-sbom-vulnerabilities.js',
      'scripts/check-license-policy.js',
      'scripts/scan-release-artifacts.js',
      'scripts/verify-build-provenance.js',
      'scripts/post-release-smoke-plan.js',
      'scripts/observe-release-health.js',
      'src/artifact-malware.js',
      'src/release-smoke.js',
      'src/release-health.js',
      'support/license-policy.json',
      'support/release-health.example.json',
      'test/sbom-vulnerability-gate.test.js',
      'test/license-policy.test.js',
      'test/artifact-malware.test.js',
      'test/downloaded-release-provenance.test.js',
      'test/release-smoke-plan.test.js',
      'test/release-health.test.js',
    ];
    for (const file of files) {
      const target = path.join(f.root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      if (file.endsWith('release-assets.yml')) {
        writeFileSync(target, [
          'scripts/check-sbom-vulnerabilities.js',
          'scripts/check-license-policy.js',
          'scripts/scan-release-artifacts.js',
          'freshclam',
          'verify:provenance',
        ].join('\n'));
      } else if (file.endsWith('container-publish.yml')) {
        writeFileSync(target, 'platforms: linux/amd64,linux/arm64\nverify-container-manifest.js\n');
      } else writeFileSync(target, '{}\n');
    }

    const plan = createDeploymentPlan(f.root);
    for (const id of [
      'multi-architecture',
      'sbom-vulnerability',
      'sbom-license',
      'artifact-malware',
      'downloaded-provenance',
      'post-release-smoke',
      'release-health-window',
    ]) {
      assert.equal(plan.checks.find((item) => item.id === id)?.status, 'configured', id);
    }
    assert.equal(plan.checks.find((item) => item.id === 'approval')?.status, 'pending');
    assert.equal(plan.ready, false);
    assert.equal(plan.publishPerformed, false);
    assert.ok(plan.targets.find((target) => target.id === 'oci').gates.some((gate) => gate.id === 'sbom-vulnerability'));
    assert.ok(plan.targets.find((target) => target.id === 'npm').gates.some((gate) => gate.id === 'downloaded-provenance'));
  } finally {
    f.cleanup();
  }
});
