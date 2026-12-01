import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchReleaseEnvironment,
  inspectReleaseEnvironment,
} from '../scripts/verify-release-environment.js';

const tag = 'v0.1.1';
const environment = (name = 'npm') => ({
  name,
  protection_rules: [{
    type: 'required_reviewers',
    prevent_self_review: true,
    reviewers: [
      { type: 'User', reviewer: { id: 237744849, login: 'manit6752025' } },
    ],
  }],
  deployment_branch_policy: {
    protected_branches: false,
    custom_branch_policies: true,
  },
});
const policies = (name = 'v*.*.*', type) => ({
  total_count: 1,
  branch_policies: [{ id: 91, name, ...(type ? { type } : {}) }],
});

test('release environment audit accepts reviewer-protected npm environment and exact release tag policy', () => {
  assert.deepEqual(inspectReleaseEnvironment(environment(), policies(), {
    expectedName: 'npm',
    releaseTag: tag,
  }), []);
});

test('release environment audit accepts the independently protected PyPI publisher environment', () => {
  assert.deepEqual(inspectReleaseEnvironment(environment('pypi'), policies(), {
    expectedName: 'pypi',
    releaseTag: tag,
  }), []);
});

test('release environment audit rejects missing reviewer, self-review, or a broad branch policy', () => {
  const noReviewers = environment();
  noReviewers.protection_rules[0].reviewers = [];
  assert.ok(inspectReleaseEnvironment(noReviewers, policies(), {
    expectedName: 'npm', releaseTag: tag,
  }).some((message) => message.includes('valid required reviewer')));

  const selfReviewAllowed = environment();
  selfReviewAllowed.protection_rules[0].prevent_self_review = false;
  assert.ok(inspectReleaseEnvironment(selfReviewAllowed, policies(), {
    expectedName: 'npm', releaseTag: tag,
  }).some((message) => message.includes('prevent self-review')));

  const broad = environment();
  broad.deployment_branch_policy = { protected_branches: true, custom_branch_policies: false };
  assert.ok(inspectReleaseEnvironment(broad, policies(), {
    expectedName: 'npm', releaseTag: tag,
  }).some((message) => message.includes('custom branch/tag pattern')));
});

test('release environment audit rejects missing policy, wrong environment identity and invalid tag', () => {
  assert.ok(inspectReleaseEnvironment(environment(), policies('main'), {
    expectedName: 'npm', releaseTag: tag,
  }).some((message) => message.includes('exact release deployment pattern')));
  assert.ok(inspectReleaseEnvironment(environment('staging'), policies(), {
    expectedName: 'npm', releaseTag: tag,
  }).some((message) => message.includes('environment name')));
  assert.ok(inspectReleaseEnvironment(environment(), policies(), {
    expectedName: 'npm', releaseTag: 'latest',
  }).some((message) => message.includes('semantic version tag')));
  assert.ok(inspectReleaseEnvironment(environment(), policies('v*.*.*', 'branch'), {
    expectedName: 'npm', releaseTag: tag,
  }).some((message) => message.includes('configured for branches')));
});

test('release environment HTTP audit reads only the expected GitHub endpoints with the supplied short-lived token', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    const body = requests.length === 1 ? environment('release') : policies();
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const report = await fetchReleaseEnvironment({
    repository: 'NetCore-Technologies/FORGE',
    environmentName: 'release',
    releaseTag: tag,
    token: 'test-token-never-returned',
    fetchImpl,
  });
  assert.equal(report.ok, true);
  assert.equal(report.environment, 'release');
  assert.equal(requests.length, 2);
  assert.ok(requests[0].url.endsWith('/environments/release'));
  assert.ok(requests[1].url.endsWith('/environments/release/deployment-branch-policies?per_page=100&page=1'));
  assert.ok(requests.every((request) => request.options.method === 'GET'));
  assert.ok(requests.every((request) => request.options.headers.Authorization === 'Bearer test-token-never-returned'));
  assert.equal(JSON.stringify(report).includes('test-token-never-returned'), false);
});

test('release environment HTTP audit fails closed on API errors and incomplete policy listings', async () => {
  await assert.rejects(fetchReleaseEnvironment({
    repository: 'NetCore-Technologies/FORGE',
    environmentName: 'npm',
    releaseTag: tag,
    token: 'test-token',
    fetchImpl: async () => ({ ok: false, status: 404, text: async () => '' }),
  }), /HTTP 404/);

  await assert.rejects(fetchReleaseEnvironment({
    repository: 'NetCore-Technologies/FORGE',
    environmentName: 'npm',
    releaseTag: tag,
    token: 'test-token',
    fetchImpl: async (url) => ({
      ok: true,
      status: 200,
      text: async () => String(url).endsWith('/deployment-branch-policies?per_page=100&page=1')
        ? JSON.stringify({ name: 'npm' })
        : JSON.stringify(environment()),
    }),
  }), /incomplete or exceeds/);
});
