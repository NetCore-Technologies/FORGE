import { createPublicKey, verify as verifySignature } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
export const GITHUB_OIDC_JWKS_URL = GITHUB_OIDC_ISSUER + '/.well-known/jwks';
export const NPM_OIDC_AUDIENCE = 'npm:registry.npmjs.org';
const MAX_TOKEN_CHARS = 64 * 1024;
const MAX_JWKS_BYTES = 1024 * 1024;
const MAX_TOKEN_RESPONSE_BYTES = 96 * 1024;

function decodeJsonSegment(segment, label) {
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  } catch (cause) {
    throw new Error('GitHub OIDC ' + label + ' segment is not valid JSON: ' + cause.message);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('GitHub OIDC ' + label + ' segment must contain a JSON object.');
  }
  return parsed;
}

function parseJwt(token) {
  if (typeof token !== 'string' || token.length < 64 || token.length > MAX_TOKEN_CHARS) {
    throw new Error('GitHub OIDC token is missing or outside the permitted size limit.');
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) {
    throw new Error('GitHub OIDC token must be a three-part compact JWT.');
  }
  const header = decodeJsonSegment(parts[0], 'header');
  const claims = decodeJsonSegment(parts[1], 'claims');
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
    throw new Error('GitHub OIDC token must use an identified RS256 signing key.');
  }
  const signature = Buffer.from(parts[2], 'base64url');
  if (!signature.length || signature.length > 1024) throw new Error('GitHub OIDC signature has an invalid size.');
  return { header, claims, signedContent: parts[0] + '.' + parts[1], signature };
}

export function inspectGitHubOidcClaims(claims, {
  audience = NPM_OIDC_AUDIENCE,
  repository,
  ref,
  workflowFile,
  nowSeconds = Math.floor(Date.now() / 1000),
  clockSkewSeconds = 60,
} = {}) {
  const errors = [];
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) {
    return ['GitHub OIDC token claims must be a JSON object.'];
  }
  if (typeof audience !== 'string' || !audience.trim()) errors.push('An exact OIDC audience is required.');
  if (claims.iss !== GITHUB_OIDC_ISSUER) errors.push('OIDC issuer does not match the GitHub Actions issuer.');
  const actualAudience = claims.aud;
  const validAudience = typeof actualAudience === 'string'
    ? actualAudience === audience
    : Array.isArray(actualAudience) && actualAudience.length === 1 && actualAudience[0] === audience;
  if (!validAudience) errors.push('OIDC audience must equal ' + audience + '.');
  if (typeof claims.sub !== 'string' || !claims.sub.trim()) errors.push('OIDC subject claim is missing.');

  if (typeof repository !== 'string' || !repository.trim() || claims.repository !== repository) {
    errors.push('OIDC repository claim does not match the expected repository.');
  }
  if (typeof ref !== 'string' || !/^refs\/tags\/v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(ref) || claims.ref !== ref) {
    errors.push('OIDC ref claim must match the exact versioned release tag.');
  }
  if (claims.ref_type !== 'tag') errors.push('OIDC ref_type claim must identify a tag.');
  if (!['push', 'workflow_dispatch'].includes(claims.event_name)) errors.push('OIDC event_name claim must be push or workflow_dispatch for a versioned release tag.');
  if (claims.runner_environment !== 'github-hosted') {
    errors.push('npm trusted publishing requires a GitHub-hosted runner identity.');
  }
  if (typeof workflowFile !== 'string' || !/^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/.test(workflowFile)) {
    errors.push('Expected OIDC workflow filename is invalid.');
  } else {
    const expectedWorkflowRef = repository + '/' + workflowFile + '@' + ref;
    if (claims.workflow_ref !== expectedWorkflowRef) {
      errors.push('OIDC workflow_ref must match ' + expectedWorkflowRef + '.');
    }
  }

  const now = Number.isSafeInteger(nowSeconds) ? nowSeconds : Math.floor(Date.now() / 1000);
  const skew = Number.isSafeInteger(clockSkewSeconds) && clockSkewSeconds >= 0 && clockSkewSeconds <= 300
    ? clockSkewSeconds
    : 60;
  if (!Number.isSafeInteger(claims.iat) || claims.iat > now + skew) {
    errors.push('OIDC issued-at claim is missing or in the future.');
  }
  if (!Number.isSafeInteger(claims.nbf) || claims.nbf > now + skew) {
    errors.push('OIDC not-before claim is missing or not yet valid.');
  }
  if (!Number.isSafeInteger(claims.exp) || claims.exp <= now - skew) {
    errors.push('OIDC token is expired or has no valid expiry.');
  }
  if (Number.isSafeInteger(claims.iat) && Number.isSafeInteger(claims.exp)
    && (claims.exp <= claims.iat || claims.exp - claims.iat > 3600)) {
    errors.push('OIDC token lifetime is invalid or exceeds one hour.');
  }
  return errors;
}

async function readResponseText(response, maxBytes, label) {
  if (!response || response.ok !== true || typeof response.text !== 'function') {
    throw new Error(label + ' request did not return a successful text response.');
  }
  const text = await response.text();
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(label + ' response exceeds its size limit.');
  }
  return text;
}

export async function requestGitHubOidcToken({
  requestUrl,
  requestToken,
  audience = NPM_OIDC_AUDIENCE,
  fetchImpl = fetch,
} = {}) {
  if (typeof requestToken !== 'string' || !requestToken.trim()) {
    throw new Error('GitHub Actions did not provide an OIDC request token.');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function.');
  let url;
  try { url = new URL(requestUrl); }
  catch { throw new Error('GitHub Actions OIDC request URL is invalid.'); }
  if (url.protocol !== 'https:'
    || !url.hostname.endsWith('.actions.githubusercontent.com')
    || !url.pathname.includes('/idtoken/')
    || url.username || url.password || url.hash) {
    throw new Error('GitHub Actions OIDC request URL is not a trusted GitHub-hosted ID-token endpoint.');
  }
  if (typeof audience !== 'string' || !audience.trim()) throw new Error('OIDC audience is required.');
  url.searchParams.set('audience', audience);

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: 'Bearer ' + requestToken,
        Accept: 'application/json',
      },
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(10000),
    });
  } catch (cause) {
    throw new Error('Unable to obtain a GitHub Actions OIDC token: ' + cause.message);
  }
  const body = await readResponseText(response, MAX_TOKEN_RESPONSE_BYTES, 'GitHub Actions OIDC');
  let result;
  try { result = JSON.parse(body); }
  catch { throw new Error('GitHub Actions OIDC endpoint returned malformed JSON.'); }
  if (!result || typeof result.value !== 'string' || !result.value.trim()) {
    throw new Error('GitHub Actions OIDC endpoint did not return a token value.');
  }
  return result.value;
}

async function verifyJwtSignature(parsed, { fetchImpl = fetch } = {}) {
  let response;
  try {
    response = await fetchImpl(GITHUB_OIDC_JWKS_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(10000),
    });
  } catch (cause) {
    throw new Error('Unable to retrieve the GitHub OIDC signing keys: ' + cause.message);
  }
  const body = await readResponseText(response, MAX_JWKS_BYTES, 'GitHub OIDC JWKS');
  let jwks;
  try { jwks = JSON.parse(body); }
  catch { throw new Error('GitHub OIDC JWKS endpoint returned malformed JSON.'); }
  if (!jwks || !Array.isArray(jwks.keys) || jwks.keys.length === 0 || jwks.keys.length > 100) {
    throw new Error('GitHub OIDC JWKS key set is malformed or outside its size limit.');
  }
  const candidates = jwks.keys.filter((key) => key && key.kid === parsed.header.kid
    && key.kty === 'RSA' && (!key.use || key.use === 'sig') && (!key.alg || key.alg === 'RS256'));
  if (candidates.length !== 1) throw new Error('GitHub OIDC signing key ID is missing or ambiguous.');
  let publicKey;
  try { publicKey = createPublicKey({ key: candidates[0], format: 'jwk' }); }
  catch (cause) { throw new Error('GitHub OIDC signing key is invalid: ' + cause.message); }
  const valid = verifySignature(
    'RSA-SHA256',
    Buffer.from(parsed.signedContent, 'utf8'),
    publicKey,
    parsed.signature,
  );
  if (!valid) throw new Error('GitHub OIDC token signature verification failed.');
}

export async function verifyGitHubOidcToken({
  requestUrl,
  requestToken,
  audience = NPM_OIDC_AUDIENCE,
  repository,
  ref,
  workflowFile,
  nowSeconds,
  fetchImpl = fetch,
} = {}) {
  const token = await requestGitHubOidcToken({ requestUrl, requestToken, audience, fetchImpl });
  const parsed = parseJwt(token);
  await verifyJwtSignature(parsed, { fetchImpl });
  const errors = inspectGitHubOidcClaims(parsed.claims, {
    audience,
    repository,
    ref,
    workflowFile,
    nowSeconds,
  });
  if (errors.length) throw new Error('GitHub OIDC identity validation failed: ' + errors.join(' '));
  return {
    ok: true,
    issuer: parsed.claims.iss,
    audience,
    repository: parsed.claims.repository,
    ref: parsed.claims.ref,
    workflowRef: parsed.claims.workflow_ref,
    runnerEnvironment: parsed.claims.runner_environment,
    expiresAt: parsed.claims.exp,
  };
}

async function run() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const tag = process.env.FORGE_RELEASE_TAG || '';
  const repository = process.env.GITHUB_REPOSITORY || '';
  const ref = process.env.GITHUB_REF || '';
  const workflowFile = process.env.FORGE_OIDC_WORKFLOW_FILE || '.github/workflows/npm-publish.yml';
  const audience = process.env.FORGE_OIDC_AUDIENCE || NPM_OIDC_AUDIENCE;
  if (!tag || ref !== 'refs/tags/' + tag) throw new Error('Release tag and GitHub ref do not match.');
  if (manifest.repository?.url !== 'https://github.com/' + repository + '.git') {
    throw new Error('package.json repository URL does not match the current GitHub repository.');
  }
  const report = await verifyGitHubOidcToken({
    requestUrl: process.env.ACTIONS_ID_TOKEN_REQUEST_URL,
    requestToken: process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
    audience,
    repository,
    ref,
    workflowFile,
  });
  process.stdout.write('GitHub OIDC claims verified for ' + report.repository + '@' + report.ref
    + ' (' + report.audience + ', ' + report.runnerEnvironment + ').\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((cause) => {
    process.stderr.write('GitHub OIDC verification failed: ' + cause.message + '\n');
    process.exitCode = 1;
  });
}
