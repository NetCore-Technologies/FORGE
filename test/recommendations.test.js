import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTaskRecommendations } from '../src/recommendations.js';

const plan = { checks: [{ name: 'node:test', adapter: 'node' }] };

test('recommendations prioritize a first verification when checks exist but no trace does', () => {
  const result = buildTaskRecommendations({ plan, traces: [], deployment: { checks: [] } });
  assert.equal(result.source, 'deterministic-local-signals');
  assert.equal(result.recommendations[0].id, 'first-verification');
  assert.equal(result.recommendations[0].route, '/planner');
  assert.equal(result.recommendations[0].automaticAction, false);
});

test('recommendations lead with a failed trace review and never execute a retry', () => {
  const result = buildTaskRecommendations({
    plan,
    traces: [{ traceId: 'abc', status: 'failed', score: 25 }],
    deployment: { checks: [] },
  });
  assert.equal(result.recommendations[0].id, 'review-latest-failure');
  assert.equal(result.recommendations[0].priority, 'urgent');
  assert.equal(result.recommendations[0].route, '/traces');
  assert.equal(result.recommendations[0].automaticAction, false);
});

test('recommendations explain that public APT activation remains gated by protected signing and Pages', () => {
  const result = buildTaskRecommendations({
    plan,
    traces: [{ traceId: 'abc', status: 'passed', score: 100 }],
    deployment: {
      checks: [{
        id: 'apt-key',
        status: 'blocked',
        detail: 'Repository status is not-yet-published.',
      }],
    },
  });
  const apt = result.recommendations.find((item) => item.id === 'apt-signing-credentials');
  assert.ok(apt);
  assert.match(apt.reason, /Protected signing credentials and a successful signed Pages deployment/);
  assert.equal(apt.route, '/installations');
  assert.equal(apt.automaticAction, false);
});

test('recommendations handle projects with no supported checks', () => {
  const result = buildTaskRecommendations({ plan: { checks: [] }, traces: [], deployment: null });
  assert.equal(result.recommendations[0].id, 'discover-checks');
  assert.equal(result.recommendations[0].route, '/readiness');
});
