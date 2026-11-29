import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeDiagnosticText, summarizeExecutionTrace } from '../src/trace-analysis.js';

test('diagnostic sanitizer redacts common credentials and removes terminal control sequences', () => {
  const input = [
    '\u001b[31mFAIL\u001b[0m',
    'Authorization: Bearer abc.def.ghi',
    'password=hunter2 token:ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'AWS AKIA1234567890ABCDEF',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature',
  ].join('\n');
  const output = sanitizeDiagnosticText(input);
  assert.doesNotMatch(output, /hunter2|ghp_abcdefghijklmnopqrstuvwxyz|AKIA1234567890ABCDEF|abc\.def\.ghi|eyJhbGciOiJIUzI1NiJ9/);
  assert.match(output, /\[REDACTED/);
  assert.doesNotMatch(output, /\u001b/);
});

test('trace summary explains failed checks from status, error codes and redacted diagnostic tails', () => {
  const summary = summarizeExecutionTrace({
    traceId: 'abc',
    status: 'failed',
    evaluation: { score: 50 },
    events: [
      { type: 'verification.check.completed', data: {
        name: 'node:test', status: 'passed', durationMs: 120, attempts: 1, retryCount: 0, exitCode: 0,
      } },
      { type: 'verification.check.completed', data: {
        name: 'node:lint', status: 'failed', durationMs: 200, attempts: 2,
        retryCount: 1, exitCode: 1, diagnostic: 'password=secret-value\nESLint found 3 problems',
      } },
      { type: 'engine.run.completed', data: { durationMs: 400 } },
    ],
  });
  assert.equal(summary.counts.total, 2);
  assert.equal(summary.counts.passed, 1);
  assert.equal(summary.counts.failed, 1);
  assert.equal(summary.score, 50);
  assert.equal(summary.failedChecks[0].name, 'node:lint');
  assert.match(summary.recommendations[0].cause, /non-zero exit code/);
  assert.match(summary.checks[1].diagnostic, /\[REDACTED\]/);
  assert.doesNotMatch(summary.checks[1].diagnostic, /secret-value/);
  assert.equal(summary.diagnosticsCaptured, true);
});

test('trace summary handles skipped checks and malformed trace inputs safely', () => {
  const summary = summarizeExecutionTrace({
    traceId: 'empty', status: 'incomplete', events: [
      { type: 'verification.check.skipped', data: { name: 'optional:build', reason: 'not selected' } },
    ],
  });
  assert.equal(summary.counts.skipped, 1);
  assert.equal(summary.diagnosticsCaptured, false);
  assert.ok(summary.recommendations.some((item) => item.check === 'verification plan'));
  assert.throws(() => summarizeExecutionTrace({ traceId: 'bad', events: 'invalid' }), /valid execution trace/);
});
