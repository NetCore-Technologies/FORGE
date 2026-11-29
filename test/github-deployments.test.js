import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchGitHubDeploymentStatuses, parseGitHubRepository,
} from '../src/github-deployments.js';

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('GitHub repository detection accepts HTTPS SSH and SCP remotes without credentials', () => {
  for (const remote of [
    'https://github.com/NetCore-Technologies/FORGE.git',
    'ssh://git@github.com/NetCore-Technologies/FORGE.git',
    'git@github.com:NetCore-Technologies/FORGE.git',
  ]) {
    assert.deepEqual(parseGitHubRepository(remote), {
      owner: 'NetCore-Technologies',
      repository: 'FORGE',
    });
  }
  for (const remote of [
    'https://user:password@github.com/owner/repo.git',
    'https://github.com.evil.example/owner/repo',
    'https://github.com/owner/repo?token=secret',
    'https://github.com/owner/repo/extra',
    'https://github.example.com/owner/repo',
    'file:///etc/passwd',
    'git@attacker.example:owner/repo.git',
  ]) assert.equal(parseGitHubRepository(remote), null);
});

test('deployment adapter fetches bounded deployment history and latest status from fixed GitHub API paths', async () => {
  const calls = [];
  const report = await fetchGitHubDeploymentStatuses({
    remote: 'git@github.com:NetCore-Technologies/FORGE.git',
    token: 'test-token',
    now: () => 0,
    fetchImplementation: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/actions/runs?per_page=3')) {
        return jsonResponse({ workflow_runs: [{
          id: 333, name: 'Release build', path: '.github/workflows/release.yml',
          head_branch: 'main', head_sha: 'd'.repeat(40), event: 'push',
          status: 'completed', conclusion: 'success', run_attempt: 2,
          actor: { login: 'release-bot' }, created_at: '2026-11-29T09:00:00Z',
          updated_at: '2026-11-29T09:05:00Z',
        }] });
      }
      if (url.endsWith('/deployments?per_page=3')) {
        return jsonResponse([
          {
            id: 42, environment: 'production', ref: 'v1.2.3',
            sha: 'a'.repeat(40), task: 'deploy', description: 'Release deployment',
            creator: { login: 'release-bot' }, created_at: '2026-11-29T10:00:00Z',
            production_environment: true,
          },
          {
            id: 41, environment: 'staging', ref: 'main', sha: 'b'.repeat(40),
            created_at: '2026-11-28T10:00:00Z',
          },
        ]);
      }
      if (url.endsWith('/deployments/42/statuses?per_page=1')) {
        return jsonResponse([{
          state: 'success', description: 'Pages deployment succeeded',
          target_url: 'https://github.com/NetCore-Technologies/FORGE/actions/runs/123',
          creator: { login: 'github-actions' }, created_at: '2026-11-29T10:02:00Z',
        }]);
      }
      if (url.endsWith('/deployments/41/statuses?per_page=1')) {
        return jsonResponse([{ state: 'in_progress', description: 'Building image' }]);
      }
      throw new Error('Unexpected URL: ' + url);
    },
    limit: 3,
  });
  assert.equal(report.available, true);
  assert.equal(report.repository, 'NetCore-Technologies/FORGE');
  assert.equal(report.deployments.length, 2);
  assert.equal(report.deployments[0].latestStatus.state, 'success');
  assert.equal(report.deployments[0].latestStatus.environmentUrl, 'https://github.com/NetCore-Technologies/FORGE/actions/runs/123');
  assert.equal(report.deployments[0].production, true);
  assert.equal(report.deployments[1].latestStatus.state, 'in_progress');
  assert.equal(report.workflowRuns.length, 1);
  assert.equal(report.workflowRuns[0].name, 'Release build');
  assert.equal(report.workflowRuns[0].conclusion, 'success');
  assert.equal(report.workflowRuns[0].attempt, 2);
  assert.equal(report.workflowRuns[0].detailsUrl, 'https://github.com/NetCore-Technologies/FORGE/actions/runs/333');
  assert.equal(report.actionsError, null);
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.equal(new URL(call.url).origin, 'https://api.github.com');
    assert.equal(call.options.redirect, 'error');
    assert.equal(call.options.headers.Authorization, 'Bearer test-token');
    assert.equal(call.options.headers['X-GitHub-Api-Version'], '2022-11-28');
  }
});

test('deployment adapter does not request arbitrary remotes or expose credentials', async () => {
  let calls = 0;
  const report = await fetchGitHubDeploymentStatuses({
    remote: 'https://attacker.example/owner/repo',
    token: 'top-secret',
    fetchImplementation: async () => { calls += 1; return jsonResponse([]); },
  });
  assert.equal(report.available, false);
  assert.equal(calls, 0);
  assert.equal(JSON.stringify(report).includes('top-secret'), false);
});

test('deployment adapter contains per-deployment status failures and bounds API errors', async () => {
  const report = await fetchGitHubDeploymentStatuses({
    remote: 'https://github.com/example/project',
    token: '',
    fetchImplementation: async (url) => {
      if (url.endsWith('/deployments?per_page=2')) return jsonResponse([
        { id: 7, environment: 'production', ref: 'main', sha: 'c'.repeat(40) },
      ]);
      return jsonResponse({ message: 'Not Found' }, 404);
    },
    limit: 2,
  });
  assert.equal(report.available, true);
  assert.equal(report.deployments[0].latestStatus, null);
  assert.match(report.deployments[0].statusError, /HTTP 404/);
});

test('workflow history degrades independently when Actions read access is unavailable', async () => {
  const report = await fetchGitHubDeploymentStatuses({
    remote: 'https://github.com/example/project',
    fetchImplementation: async (url) => {
      if (url.endsWith('/deployments?per_page=2')) return jsonResponse([]);
      if (url.endsWith('/actions/runs?per_page=2')) return jsonResponse({ message: 'Resource not accessible by integration' }, 403);
      throw new Error('Unexpected request');
    },
    limit: 2,
  });
  assert.equal(report.available, true);
  assert.deepEqual(report.deployments, []);
  assert.deepEqual(report.workflowRuns, []);
  assert.match(report.actionsError, /HTTP 403/);
});

test('deployment adapter rejects oversized and malformed deployment responses', async () => {
  await assert.rejects(fetchGitHubDeploymentStatuses({
    remote: 'https://github.com/example/project',
    fetchImplementation: async () => new Response('x'.repeat(70 * 1024), { status: 200 }),
  }), /64 KiB/);
  await assert.rejects(fetchGitHubDeploymentStatuses({
    remote: 'https://github.com/example/project',
    fetchImplementation: async () => jsonResponse({ deployments: [] }),
  }), /must be an array/);
  await assert.rejects(fetchGitHubDeploymentStatuses({
    remote: 'https://github.com/example/project',
    token: 'bad\nheader',
    fetchImplementation: async () => jsonResponse([]),
  }), /single-line/);
});
