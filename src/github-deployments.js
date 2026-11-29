const API_ROOT = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const MAX_DEPLOYMENTS = 10;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_TIMEOUT_MS = 15_000;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}$/;
const STATES = new Set([
  'queued', 'pending', 'in_progress', 'success', 'failure', 'error', 'inactive',
]);

function parsePath(value) {
  const parts = value.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repository] = parts.map((part) => part.replace(/\.git$/i, ''));
  if (!OWNER.test(owner) || !REPOSITORY.test(repository) || repository === '.' || repository === '..') return null;
  return { owner, repository };
}

/**
 * Resolve only public github.com remotes. Credentials, custom hosts, query strings
 * and extra path components are rejected; no arbitrary remote URL is fetched.
 */
export function parseGitHubRepository(remote) {
  if (typeof remote !== 'string' || !remote.trim() || remote.length > 2048
    || /[\u0000-\u001f\u007f]/.test(remote)) return null;
  const value = remote.trim();
  const scp = value.match(/^(?:git@)?github\.com:([^?#]+)$/i);
  if (scp) return parsePath(scp[1]);
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['https:', 'ssh:'].includes(url.protocol)
    || url.hostname.toLowerCase() !== 'github.com'
    || url.port || url.search || url.hash || url.password
    || (url.protocol === 'https:' && url.username)
    || (url.protocol === 'ssh:' && url.username && url.username !== 'git')) return null;
  return parsePath(url.pathname);
}

function boundedText(value, maximum = 240) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, maximum);
}

function safeDetailsUrl(owner, repository) {
  return 'https://github.com/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repository) + '/deployments';
}

function parseTimestamp(value) {
  if (typeof value !== 'string' || value.length > 64 || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

function parseDeployment(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Number.isSafeInteger(value.id) || value.id < 1) return null;
  return {
    id: value.id,
    environment: boundedText(value.environment, 80) || 'unknown',
    ref: boundedText(value.ref, 160),
    sha: typeof value.sha === 'string' && /^[a-f0-9]{7,64}$/i.test(value.sha) ? value.sha : '',
    task: boundedText(value.task, 80),
    description: boundedText(value.description, 240),
    creator: boundedText(value.creator?.login, 80),
    createdAt: parseTimestamp(value.created_at),
    updatedAt: parseTimestamp(value.updated_at),
    production: value.production_environment === true,
    transient: value.transient_environment === true,
  };
}

function parseWorkflowRun(value, owner, repository) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Number.isSafeInteger(value.id) || value.id < 1) return null;
  const statuses = new Set(['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending']);
  const conclusions = new Set([
    'success', 'failure', 'neutral', 'cancelled', 'skipped',
    'timed_out', 'action_required', 'stale', 'startup_failure',
  ]);
  return {
    id: value.id,
    name: boundedText(value.name, 120) || 'Workflow run',
    workflow: boundedText(value.path, 160),
    branch: boundedText(value.head_branch, 100),
    sha: typeof value.head_sha === 'string' && /^[a-f0-9]{7,64}$/i.test(value.head_sha) ? value.head_sha : '',
    event: boundedText(value.event, 60),
    status: typeof value.status === 'string' && statuses.has(value.status) ? value.status : 'unknown',
    conclusion: typeof value.conclusion === 'string' && conclusions.has(value.conclusion) ? value.conclusion : null,
    attempt: Number.isSafeInteger(value.run_attempt) && value.run_attempt > 0 ? value.run_attempt : 1,
    actor: boundedText(value.actor?.login, 80),
    createdAt: parseTimestamp(value.created_at),
    updatedAt: parseTimestamp(value.updated_at),
    detailsUrl: 'https://github.com/' + encodeURIComponent(owner) + '/'
      + encodeURIComponent(repository) + '/actions/runs/' + value.id,
  };
}

function parseStatus(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const state = typeof value.state === 'string' && STATES.has(value.state) ? value.state : 'unknown';
  const targetUrl = (() => {
    if (typeof value.target_url !== 'string' || value.target_url.length > 2048) return null;
    try {
      const url = new URL(value.target_url);
      return url.protocol === 'https:' && url.hostname.toLowerCase() === 'github.com'
        && !url.username && !url.password && !url.port && !url.hash ? url.toString() : null;
    } catch { return null; }
  })();
  return {
    state,
    description: boundedText(value.description, 240),
    environmentUrl: targetUrl,
    creator: boundedText(value.creator?.login, 80),
    createdAt: parseTimestamp(value.created_at),
    updatedAt: parseTimestamp(value.updated_at),
  };
}

async function readJsonResponse(response) {
  if (!response || typeof response.ok !== 'boolean') {
    throw new Error('GitHub returned an invalid response.');
  }
  if (!response.ok) {
    throw new Error('GitHub API returned HTTP ' + response.status + '.');
  }
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new Error('GitHub deployment response exceeds the 64 KiB limit.');
  }
  let text;
  if (typeof response.text === 'function') text = await response.text();
  else if (typeof response.json === 'function') text = JSON.stringify(await response.json());
  else throw new Error('GitHub deployment response body is unavailable.');
  if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error('GitHub deployment response exceeds the 64 KiB limit.');
  }
  return JSON.parse(text);
}

async function requestJson(url, { fetchImplementation, headers, timeoutMs }) {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImplementation(url, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers,
    });
    return await readJsonResponse(response);
  } catch (cause) {
    if (controller.signal.aborted) throw new Error('GitHub deployment request timed out.');
    throw cause;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function fetchGitHubDeploymentStatuses({
  remote,
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || process.env.FORGE_GITHUB_TOKEN || '',
  fetchImplementation = globalThis.fetch,
  timeoutMs = 8000,
  limit = MAX_DEPLOYMENTS,
} = {}) {
  const repository = parseGitHubRepository(remote);
  if (!repository) {
    return {
      available: false,
      reason: 'No supported public github.com origin remote was detected.',
      repository: null,
      fetchedAt: new Date().toISOString(),
      deployments: [],
    };
  }
  if (typeof fetchImplementation !== 'function') throw new TypeError('A fetch implementation is required.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new RangeError('timeoutMs must be an integer between 500 and 15000.');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_DEPLOYMENTS) {
    throw new RangeError('limit must be between 1 and 10.');
  }
  if (typeof token !== 'string' || token.length > 512 || /[\r\n\u0000]/.test(token)) {
    throw new TypeError('GitHub token must be a bounded single-line string.');
  }
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': API_VERSION,
    'User-Agent': 'FORGE-Deployment-Status',
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  };
  const apiPath = API_ROOT + '/repos/' + encodeURIComponent(repository.owner)
    + '/' + encodeURIComponent(repository.repository);
  const [entries, workflowPayload] = await Promise.all([
    requestJson(apiPath + '/deployments?per_page=' + limit, {
      fetchImplementation, headers, timeoutMs,
    }),
    requestJson(apiPath + '/actions/runs?per_page=' + limit, {
      fetchImplementation, headers, timeoutMs,
    }).then((value) => ({ value })).catch((error) => ({ error })),
  ]);
  if (!Array.isArray(entries)) throw new Error('GitHub deployment list response must be an array.');
  const actionsError = workflowPayload.error
    ? (workflowPayload.error instanceof Error ? workflowPayload.error.message : String(workflowPayload.error)).slice(0, 240)
    : null;
  const workflowEntries = workflowPayload.value?.workflow_runs;
  const workflowRuns = Array.isArray(workflowEntries)
    ? workflowEntries.slice(0, limit).map((item) => parseWorkflowRun(item, repository.owner, repository.repository)).filter(Boolean)
    : [];
  const normalizedActionsError = actionsError
    || (!Array.isArray(workflowEntries) ? 'GitHub Actions run response was unavailable or malformed.' : null);
  if (entries.length > 100) throw new Error('GitHub returned more than the requested deployment page limit.');
  const deployments = entries.slice(0, limit).map(parseDeployment).filter(Boolean);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < deployments.length) {
      const index = nextIndex++;
      const item = deployments[index];
      try {
        const statuses = await requestJson(apiPath + '/deployments/' + item.id + '/statuses?per_page=1', {
          fetchImplementation, headers, timeoutMs,
        });
        item.latestStatus = Array.isArray(statuses) ? parseStatus(statuses[0]) : null;
        item.statusError = null;
      } catch (cause) {
        item.latestStatus = null;
        item.statusError = (cause instanceof Error ? cause.message : String(cause)).slice(0, 240);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, deployments.length) }, () => worker()));
  return {
    available: true,
    reason: null,
    repository: repository.owner + '/' + repository.repository,
    detailsUrl: safeDetailsUrl(repository.owner, repository.repository),
    fetchedAt: new Date().toISOString(),
    deployments,
    workflowRuns,
    actionsError: normalizedActionsError,
  };
}
