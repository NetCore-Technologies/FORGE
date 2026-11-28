import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API_ORIGIN = 'https://api.github.com';
const API_VERSION = '2026-03-10';
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_APPROVALS = 100;

function parseRepository(repository) {
  if (typeof repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error('GITHUB_REPOSITORY must be an owner/repository pair.');
  }
  const [owner, name] = repository.split('/');
  return { owner, name };
}

export function inspectReleaseApprovalHistory(approvals, {
  environmentName,
  actorId,
  minimumApprovals = 1,
} = {}) {
  const errors = [];
  if (!Array.isArray(approvals) || approvals.length === 0 || approvals.length > MAX_APPROVALS) {
    return ['Workflow run approval history is missing or exceeds the 100-record limit.'];
  }
  if (typeof environmentName !== 'string' || !['npm', 'release'].includes(environmentName)) {
    errors.push('Expected release environment must be exactly npm or release.');
  }
  if (!Number.isSafeInteger(actorId) || actorId <= 0) {
    errors.push('GITHUB_ACTOR_ID must identify the actor who triggered the release.');
  }
  if (!Number.isSafeInteger(minimumApprovals) || minimumApprovals < 1 || minimumApprovals > 6) {
    errors.push('Minimum independent approval count must be between 1 and 6.');
  }
  if (errors.length) return errors;

  const matching = approvals.filter((entry) => (
    entry
    && entry.state === 'approved'
    && Array.isArray(entry.environments)
    && entry.environments.some((environment) => environment && environment.name === environmentName)
  ));
  if (matching.length === 0) {
    errors.push('Workflow run has no approved review record for the ' + environmentName + ' environment.');
    return errors;
  }

  const reviewers = new Map();
  for (const approval of matching) {
    const user = approval.user;
    if (!user || !Number.isSafeInteger(user.id) || user.id <= 0
      || typeof user.login !== 'string' || !user.login.trim()) {
      errors.push('Approved environment review contains an invalid reviewer identity.');
      continue;
    }
    if (user.id === actorId) {
      errors.push('The release-triggering actor cannot count as an independent environment approver.');
      continue;
    }
    reviewers.set(user.id, { id: user.id, login: user.login });
  }

  if (reviewers.size < minimumApprovals) {
    errors.push('Workflow run needs at least ' + minimumApprovals + ' distinct non-triggering reviewer approval(s) for ' + environmentName + '.');
  }
  return errors;
}

async function readApiJson(url, token, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + token,
        'X-GitHub-Api-Version': API_VERSION,
      },
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(10000),
    });
  } catch (cause) {
    throw new Error('GitHub workflow approval-history request failed: ' + cause.message);
  }
  if (!response || response.ok !== true || typeof response.text !== 'function') {
    const status = response && Number.isSafeInteger(response.status) ? response.status : 'unknown';
    throw new Error('GitHub workflow approval-history API returned HTTP ' + status + '.');
  }
  const body = await response.text();
  if (typeof body !== 'string' || Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error('GitHub workflow approval-history response exceeds the 256 KiB safety limit.');
  }
  try { return JSON.parse(body); }
  catch { throw new Error('GitHub workflow approval-history API returned malformed JSON.'); }
}

export async function fetchReleaseApprovalEvidence({
  repository,
  runId,
  environmentName,
  actorId,
  token,
  minimumApprovals = 1,
  fetchImpl = fetch,
} = {}) {
  const { owner, name } = parseRepository(repository);
  const numericRunId = typeof runId === 'string' && /^\d+$/.test(runId) ? Number(runId) : runId;
  if (!Number.isSafeInteger(numericRunId) || numericRunId <= 0) {
    throw new Error('GITHUB_RUN_ID must be a positive workflow run identifier.');
  }
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('A short-lived GitHub Actions token with Actions: read is required.');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function.');

  const url = API_ORIGIN + '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name)
    + '/actions/runs/' + numericRunId + '/approvals';
  const approvals = await readApiJson(url, token, fetchImpl);
  const errors = inspectReleaseApprovalHistory(approvals, {
    environmentName,
    actorId: typeof actorId === 'string' && /^\d+$/.test(actorId) ? Number(actorId) : actorId,
    minimumApprovals,
  });
  if (errors.length) throw new Error('Release approval evidence validation failed: ' + errors.join(' '));

  const approvedUsers = new Map();
  for (const approval of approvals) {
    if (approval && approval.state === 'approved'
      && Array.isArray(approval.environments)
      && approval.environments.some((environment) => environment && environment.name === environmentName)
      && approval.user && Number.isSafeInteger(approval.user.id)
      && approval.user.id !== Number(actorId)) {
      approvedUsers.set(approval.user.id, { id: approval.user.id, login: approval.user.login });
    }
  }
  return {
    ok: true,
    runId: numericRunId,
    environment: environmentName,
    approvals: [...approvedUsers.values()].sort((left, right) => left.id - right.id),
  };
}

async function run() {
  const repository = process.env.GITHUB_REPOSITORY || '';
  const runId = process.env.GITHUB_RUN_ID || '';
  const environmentName = process.env.FORGE_RELEASE_ENVIRONMENT || '';
  const releaseTag = process.env.FORGE_RELEASE_TAG || '';
  const releaseRef = process.env.GITHUB_REF || '';
  if (!/^v(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$/.test(releaseTag)
    || releaseRef !== 'refs/tags/' + releaseTag) {
    throw new Error('Approval evidence can only be collected for the exact versioned release tag that triggered this run.');
  }
  const actorId = process.env.GITHUB_ACTOR_ID || '';
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const minimumApprovalsText = process.env.FORGE_MINIMUM_RELEASE_APPROVALS || '1';
  if (!/^[1-6]$/.test(minimumApprovalsText)) {
    throw new Error('FORGE_MINIMUM_RELEASE_APPROVALS must be an integer from 1 to 6.');
  }
  const report = await fetchReleaseApprovalEvidence({
    repository,
    runId,
    environmentName,
    actorId,
    token,
    minimumApprovals: Number(minimumApprovalsText),
  });
  process.stdout.write('Release approval evidence verified for run ' + report.runId + ' / ' + report.environment
    + ': ' + report.approvals.length + ' independent reviewer(s) — '
    + report.approvals.map((reviewer) => reviewer.login).join(', ') + '.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((cause) => {
    process.stderr.write('Release approval evidence verification failed: ' + cause.message + '\n');
    process.exitCode = 1;
  });
}
