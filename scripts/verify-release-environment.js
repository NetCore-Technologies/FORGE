import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API_ORIGIN = 'https://api.github.com';
const API_VERSION = '2026-03-10';
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_POLICIES = 100;
const DEFAULT_POLICY_PATTERN = 'v*.*.*';

function parseRepository(repository) {
  if (typeof repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error('GITHUB_REPOSITORY must be an owner/repository pair.');
  }
  const [owner, name] = repository.split('/');
  return { owner, name };
}

function isVersionTag(tag) {
  return typeof tag === 'string'
    && /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(tag);
}

function globToRegExp(pattern) {
  let expression = '^';
  for (const character of pattern) {
    if (character === '*') expression += '[^/]*';
    else if (character === '?') expression += '[^/]';
    else if ('\\^$+?.()|{}[]'.includes(character)) expression += '\\' + character;
    else expression += character;
  }
  return new RegExp(expression + '$');
}

function readObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(label + ' response must be a JSON object.');
  }
  return value;
}

export function inspectReleaseEnvironment(environment, policyResponse, {
  expectedName,
  releaseTag,
  policyPattern = DEFAULT_POLICY_PATTERN,
  requiredReviewerCount = 1,
} = {}) {
  const errors = [];
  try { readObject(environment, 'Environment'); }
  catch (cause) { return [cause.message]; }
  try { readObject(policyResponse, 'Deployment policy'); }
  catch (cause) { return [cause.message]; }

  if (typeof expectedName !== 'string' || !expectedName.trim() || environment.name !== expectedName) {
    errors.push('GitHub environment name does not match the expected protected environment.');
  }
  if (!isVersionTag(releaseTag)) errors.push('Release environment audit requires an exact semantic version tag.');
  if (typeof policyPattern !== 'string' || !policyPattern.trim() || policyPattern.includes('/')) {
    errors.push('Release deployment policy pattern is invalid.');
  }
  if (!Number.isSafeInteger(requiredReviewerCount) || requiredReviewerCount < 1 || requiredReviewerCount > 6) {
    errors.push('Required reviewer count must be between 1 and 6.');
  }

  const protectionRules = Array.isArray(environment.protection_rules) ? environment.protection_rules : [];
  const reviewerRules = protectionRules.filter((rule) => rule && rule.type === 'required_reviewers');
  if (reviewerRules.length === 0) {
    errors.push('Environment must have a required-reviewers protection rule.');
  } else {
    const reviewers = reviewerRules.flatMap((rule) => Array.isArray(rule.reviewers) ? rule.reviewers : []);
    const validReviewers = reviewers.filter((entry) => (
      entry
      && ['User', 'Team'].includes(entry.type)
      && entry.reviewer
      && Number.isSafeInteger(entry.reviewer.id)
      && entry.reviewer.id > 0
    ));
    if (validReviewers.length < requiredReviewerCount) {
      errors.push('Environment must have at least ' + requiredReviewerCount + ' valid required reviewer(s).');
    }
    if (!reviewerRules.every((rule) => rule.prevent_self_review === true)) {
      errors.push('Environment required-reviewer protection must prevent self-review.');
    }
  }

  const deploymentPolicy = environment.deployment_branch_policy;
  if (!deploymentPolicy || deploymentPolicy.custom_branch_policies !== true
    || deploymentPolicy.protected_branches !== false) {
    errors.push('Environment must restrict deployments through custom branch/tag pattern policies.');
  }

  const totalCount = policyResponse.total_count;
  const policies = policyResponse.branch_policies;
  if (!Number.isSafeInteger(totalCount) || totalCount < 0 || totalCount > MAX_POLICIES
    || !Array.isArray(policies) || policies.length !== totalCount) {
    errors.push('Environment deployment policy list is missing, incomplete or exceeds the 100-policy limit.');
  } else {
    const matching = policies.filter((policy) => (
      policy && typeof policy.name === 'string' && policy.name === policyPattern
      && (policy.type === undefined || policy.type === 'tag')
    ));
    if (matching.length === 0) {
      errors.push('Environment must contain the exact release deployment pattern ' + policyPattern + '.');
    }
    if (isVersionTag(releaseTag) && !globToRegExp(policyPattern).test(releaseTag)) {
      errors.push('The configured release policy pattern does not match the candidate tag.');
    }
    if (policies.some((policy) => policy && policy.name === policyPattern
      && policy.type !== undefined && policy.type !== 'tag')) {
      errors.push('The release deployment policy is explicitly configured for branches, not tags.');
    }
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
    throw new Error('GitHub environment API request failed: ' + cause.message);
  }
  if (!response || response.ok !== true || typeof response.text !== 'function') {
    const status = response && Number.isSafeInteger(response.status) ? response.status : 'unknown';
    throw new Error('GitHub environment API returned HTTP ' + status + '.');
  }
  const body = await response.text();
  if (typeof body !== 'string' || Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error('GitHub environment API response exceeds the 256 KiB safety limit.');
  }
  try { return JSON.parse(body); }
  catch { throw new Error('GitHub environment API returned malformed JSON.'); }
}

export async function fetchReleaseEnvironment({
  repository,
  environmentName,
  releaseTag,
  token,
  policyPattern = DEFAULT_POLICY_PATTERN,
  fetchImpl = fetch,
} = {}) {
  const { owner, name } = parseRepository(repository);
  if (typeof environmentName !== 'string' || !['npm', 'pypi', 'release'].includes(environmentName)) {
    throw new Error('Release environment must be exactly npm, pypi or release.');
  }
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('A short-lived GitHub Actions token with Actions: read is required.');
  }
  if (!isVersionTag(releaseTag)) throw new Error('Release tag must be a valid semantic version tag.');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function.');

  const base = API_ORIGIN + '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name)
    + '/environments/' + encodeURIComponent(environmentName);
  const environment = await readApiJson(base, token, fetchImpl);
  const policies = await readApiJson(base + '/deployment-branch-policies?per_page=100&page=1', token, fetchImpl);
  const errors = inspectReleaseEnvironment(environment, policies, {
    expectedName: environmentName,
    releaseTag,
    policyPattern,
  });
  if (errors.length) throw new Error('Protected release environment validation failed: ' + errors.join(' '));
  return {
    ok: true,
    environment: environmentName,
    releaseTag,
    reviewerCount: environment.protection_rules
      .filter((rule) => rule && rule.type === 'required_reviewers')
      .reduce((count, rule) => count + (Array.isArray(rule.reviewers) ? rule.reviewers.length : 0), 0),
    preventSelfReview: true,
    deploymentPolicyPattern: policyPattern,
    policyCategory: 'GitHub API lists pattern names but does not return the branch/tag type for list responses; the release workflow is separately tag-triggered.',
  };
}

async function run() {
  const repository = process.env.GITHUB_REPOSITORY || '';
  const environmentName = process.env.FORGE_RELEASE_ENVIRONMENT || '';
  const releaseTag = process.env.FORGE_RELEASE_TAG || '';
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const report = await fetchReleaseEnvironment({
    repository,
    environmentName,
    releaseTag,
    token,
    policyPattern: process.env.FORGE_RELEASE_ENVIRONMENT_POLICY || DEFAULT_POLICY_PATTERN,
  });
  process.stdout.write('Protected release environment verified: ' + report.environment + ' for ' + report.releaseTag
    + '; ' + report.reviewerCount + ' reviewer(s), self-review blocked, deployment pattern ' + report.deploymentPolicyPattern + '.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((cause) => {
    process.stderr.write('Protected release environment audit failed: ' + cause.message + '\n');
    process.exitCode = 1;
  });
}
