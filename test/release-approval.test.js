import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchReleaseApprovalEvidence,
  inspectReleaseApprovalHistory,
} from '../scripts/verify-release-approvals.js';

const environmentName = 'npm';
const approval = (id, login, state = 'approved', environment = environmentName) => ({
  state,
  comment: 'Approved for the candidate.',
  environments: [{ id: 31, name: environment }],
  user: { id, login },
});

test('release approval evidence accepts a distinct required reviewer for the exact environment', () => {
  assert.deepEqual(inspectReleaseApprovalHistory(
    [approval(102, 'release-reviewer')],
    { environmentName, actorId: 101 },
  ), []);
});

test('release approval evidence rejects absent, pending, rejected, wrong-environment and self approvals', () => {
  const options = { environmentName, actorId: 101 };
  assert.ok(inspectReleaseApprovalHistory([], options).some((message) => message.includes('missing')));
  assert.ok(inspectReleaseApprovalHistory([approval(102, 'reviewer', 'pending')], options)
    .some((message) => message.includes('no approved review record')));
  assert.ok(inspectReleaseApprovalHistory([approval(102, 'reviewer', 'rejected')], options)
    .some((message) => message.includes('no approved review record')));
  assert.ok(inspectReleaseApprovalHistory([approval(102, 'reviewer', 'approved', 'release')], options)
    .some((message) => message.includes('no approved review record')));
  assert.ok(inspectReleaseApprovalHistory([approval(101, 'tag-pusher')], options)
    .some((message) => message.includes('triggering actor')));
});

test('release approval evidence counts distinct user IDs and supports an explicit higher threshold', () => {
  const history = [
    approval(102, 'reviewer-a'),
    approval(102, 'reviewer-a'),
    approval(103, 'reviewer-b'),
  ];
  assert.deepEqual(inspectReleaseApprovalHistory(history, {
    environmentName,
    actorId: 101,
    minimumApprovals: 2,
  }), []);
  assert.ok(inspectReleaseApprovalHistory(history.slice(0, 2), {
    environmentName,
    actorId: 101,
    minimumApprovals: 2,
  }).some((message) => message.includes('at least 2 distinct')));
});

test('PyPI release approval evidence accepts an independent reviewer and rejects the tag pusher', () => {
  assert.deepEqual(inspectReleaseApprovalHistory(
    [approval(102, 'pypi-reviewer', 'approved', 'pypi')],
    { environmentName: 'pypi', actorId: 101 },
  ), []);
  assert.ok(inspectReleaseApprovalHistory(
    [approval(101, 'tag-pusher', 'approved', 'pypi')],
    { environmentName: 'pypi', actorId: 101 },
  ).some((message) => message.includes('triggering actor')));
});

test('release approval evidence HTTP client reads the current workflow run approval history only', async () => {
  const requests = [];
  const report = await fetchReleaseApprovalEvidence({
    repository: 'NetCore-Technologies/FORGE',
    runId: '123456789',
    environmentName,
    actorId: '101',
    token: 'test-token-never-returned',
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([approval(102, 'reviewer-a')]),
      };
    },
  });
  assert.equal(report.ok, true);
  assert.equal(report.runId, 123456789);
  assert.deepEqual(report.approvals, [{ id: 102, login: 'reviewer-a' }]);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.endsWith('/actions/runs/123456789/approvals'));
  assert.equal(requests[0].options.method, 'GET');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-token-never-returned');
  assert.equal(JSON.stringify(report).includes('test-token-never-returned'), false);
});

test('release approval evidence client fails closed on malformed responses and invalid run IDs', async () => {
  await assert.rejects(fetchReleaseApprovalEvidence({
    repository: 'NetCore-Technologies/FORGE',
    runId: 0,
    environmentName,
    actorId: 101,
    token: 'test-token',
  }), /positive workflow run identifier/);

  await assert.rejects(fetchReleaseApprovalEvidence({
    repository: 'NetCore-Technologies/FORGE',
    runId: 123,
    environmentName,
    actorId: 101,
    token: 'test-token',
    fetchImpl: async () => ({ ok: false, status: 403, text: async () => '' }),
  }), /HTTP 403/);
});


test('two-person release authorization requires approvals in both environments from different users', () => {
  const history = [
    approval(102, 'release-reviewer', 'approved', 'release'),
    approval(103, 'npm-reviewer', 'approved', 'npm'),
  ];
  assert.deepEqual(inspectReleaseApprovalHistory(history, {
    environmentNames: ['release', 'npm'],
    actorId: 101,
  }), []);
  const sameReviewer = [
    approval(102, 'same-reviewer', 'approved', 'release'),
    approval(102, 'same-reviewer', 'approved', 'npm'),
  ];
  assert.ok(inspectReleaseApprovalHistory(sameReviewer, {
    environmentNames: ['release', 'npm'],
    actorId: 101,
  }).some((message) => message.includes('different reviewers')));
  assert.ok(inspectReleaseApprovalHistory([history[0]], {
    environmentNames: ['release', 'npm'],
    actorId: 101,
  }).some((message) => message.includes('no approved review record for the npm')));
  assert.ok(inspectReleaseApprovalHistory([
    approval(101, 'tag-pusher', 'approved', 'release'),
    history[1],
  ], {
    environmentNames: ['release', 'npm'],
    actorId: 101,
  }).some((message) => message.includes('triggering actor')));
});

test('two-person HTTP report returns separate environment approvals without exposing its token', async () => {
  const requests = [];
  const report = await fetchReleaseApprovalEvidence({
    repository: 'NetCore-Technologies/FORGE',
    runId: 998877,
    environmentName: 'npm',
    environmentNames: ['release', 'npm'],
    actorId: 101,
    token: 'private-token',
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([
          approval(102, 'release-reviewer', 'approved', 'release'),
          approval(103, 'npm-reviewer', 'approved', 'npm'),
        ]),
      };
    },
  });
  assert.deepEqual(report.approvalsByEnvironment.release, [{ id: 102, login: 'release-reviewer' }]);
  assert.deepEqual(report.approvalsByEnvironment.npm, [{ id: 103, login: 'npm-reviewer' }]);
  assert.equal(requests.length, 1);
  assert.equal(JSON.stringify(report).includes('private-token'), false);
});
