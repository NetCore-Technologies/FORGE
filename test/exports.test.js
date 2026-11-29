import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeExecutionPlan, serializeExecutionTrace } from '../src/exports.js';

function plan() {
  return {
    engine: 'FORGE Execution Engine',
    mode: 'local',
    profile: 'quick',
    timeoutSeconds: 90,
    retries: 1,
    concurrency: 3,
    resourceBudget: { maxConcurrency: 4, maxChecksPerRun: 40, signingSecret: 'must-not-export' },
    stages: [{ id: 'discover', label: 'Discover', mode: 'read-only' }],
    checks: [{
      name: 'node:test',
      adapter: 'node',
      command: 'npm',
      args: ['run', 'test', '--', '--reporter=dot'],
      timeoutMs: 90000,
      retryBudget: 1,
    }],
  };
}

function trace({ approval = null } = {}) {
  return {
    traceId: '7a568ef1-b76c-4237-a8d3-785bcb2d9341',
    status: 'failed',
    startedAt: '2026-11-29T01:00:00.000Z',
    completedAt: '2026-11-29T01:00:02.000Z',
    evaluation: { score: 50, verdict: 'failed', counts: { total: 2, passed: 1, failed: 1 } },
    events: [
      {
        type: 'verification.check.completed',
        timestamp: '2026-11-29T01:00:01.000Z',
        data: {
          name: 'node:test',
          status: 'passed',
          durationMs: 700,
          attempts: 1,
          retryCount: 0,
          exitCode: 0,
        },
      },
      {
        type: 'verification.check.completed',
        timestamp: '2026-11-29T01:00:02.000Z',
        data: {
          name: 'node:lint',
          status: 'failed',
          durationMs: 900,
          attempts: 2,
          retryCount: 1,
          exitCode: 1,
          diagnostic: 'Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz1234567890 token=very-secret-value',
        },
      },
      ...(approval ? [{
        type: 'engine.approval.granted',
        timestamp: approval.approvedAt,
        data: approval,
      }] : []),
      {
        type: 'engine.run.completed',
        timestamp: '2026-11-29T01:00:02.000Z',
        data: { status: 'failed', durationMs: 2000 },
      },
    ],
  };
}

test('plan export preserves deterministic stage, check and worker settings', () => {
  const parsed = JSON.parse(serializeExecutionPlan(plan()));
  assert.equal(parsed.type, 'forge.execution-plan');
  assert.equal(parsed.profile, 'quick');
  assert.equal(parsed.concurrency, 3);
  assert.deepEqual(parsed.checks.map((item) => item.name), ['node:test']);
  assert.equal(parsed.checks[0].timeoutMs, 90000);
  assert.equal(parsed.stages[0].id, 'discover');
  assert.deepEqual(parsed.resourceBudget, { maxConcurrency: 4, maxChecksPerRun: 40 });
  assert.equal(JSON.stringify(parsed).includes('must-not-export'), false);
});

test('plan export redacts credential-like command arguments', () => {
  const value = plan();
  value.checks[0].args = ['run', 'test', '--token=ghp_abcdefghijklmnopqrstuvwxyz1234567890'];
  const exported = serializeExecutionPlan(value);
  assert.equal(exported.includes('ghp_abcdefghijklmnopqrstuvwxyz1234567890'), false);
  assert.match(exported, /REDACTED/);
});

test('JSON trace export contains redacted diagnostics but no raw token', () => {
  const exported = serializeExecutionTrace(trace(), 'json');
  const parsed = JSON.parse(exported);
  assert.equal(parsed.type, 'forge.execution-result');
  assert.equal(parsed.status, 'failed');
  assert.equal(parsed.counts.failed, 1);
  assert.equal(exported.includes('ghp_abcdefghijklmnopqrstuvwxyz1234567890'), false);
  assert.equal(exported.includes('very-secret-value'), false);
  assert.match(exported, /REDACTED/);
});



test('manual approval attribution is preserved in JSON CSV and JUnit exports', () => {
  const approval = {
    approved: true,
    actor: 'forge-owner',
    method: 'control-center',
    scope: 'verification-run',
    approvedAt: '2026-11-29T01:00:00.000Z',
    note: 'Reviewed and approved',
  };
  const value = trace({ approval });
  const json = JSON.parse(serializeExecutionTrace(value, 'json'));
  assert.deepEqual(json.approval, approval);

  const csv = serializeExecutionTrace(value, 'csv');
  assert.match(csv, /approved,approver,approvalMethod,approvedAt/);
  assert.match(csv, /true,"forge-owner","control-center","2026-11-29T01:00:00.000Z"/);

  const junit = serializeExecutionTrace(value, 'junit');
  assert.match(junit, /approval\.required" value="true"/);
  assert.match(junit, /approval\.actor" value="forge-owner"/);
  assert.match(junit, /approval\.method" value="control-center"/);
});

test('CSV trace export contains stable per-check columns and escaped values', () => {
  const exported = serializeExecutionTrace(trace(), 'csv');
  assert.match(exported, /^traceId,check,status,durationMs,attempts,retryCount,exitCode,errorCode/m);
  assert.match(exported, /node:test/);
  assert.match(exported, /node:lint/);
  assert.equal(exported.includes('very-secret-value'), false);
});

test('CSV export neutralizes spreadsheet formula prefixes in check names', () => {
  const value = trace();
  value.events[0].data.name = '=HYPERLINK("https://attacker.invalid","click")';
  const exported = serializeExecutionTrace(value, 'csv');
  assert.match(exported, /"'=HYPERLINK\(/);
});

test('JUnit trace export escapes names and records failures without raw diagnostic text', () => {
  const value = trace();
  value.events[1].data.name = 'node:<lint>&';
  const exported = serializeExecutionTrace(value, 'junit');
  assert.match(exported, /<testsuite/);
  assert.match(exported, /name="node:&lt;lint&gt;&amp;"/);
  assert.match(exported, /<failure/);
  assert.equal(exported.includes('very-secret-value'), false);
});

test('export serializers reject malformed inputs and unknown formats', () => {
  assert.throws(() => serializeExecutionPlan({ checks: [] }), /valid inferred execution plan/);
  assert.throws(() => serializeExecutionTrace(trace(), 'yaml'), /json, csv or junit/);
  assert.throws(() => serializeExecutionTrace({ traceId: 'invalid', events: [] }), /valid execution trace/);
});
