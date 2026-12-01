import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  GITHUB_OIDC_ISSUER,
  GITHUB_OIDC_JWKS_URL,
  NPM_OIDC_AUDIENCE,
  inspectGitHubOidcClaims,
  requestGitHubOidcToken,
  verifyGitHubOidcToken,
} from '../scripts/verify-github-oidc.js';

const expected = {
  audience: NPM_OIDC_AUDIENCE,
  repository: 'NetCore-Technologies/FORGE',
  ref: 'refs/tags/v0.1.1',
  workflowFile: '.github/workflows/npm-publish.yml',
};

function validClaims(now) {
  return {
    iss: GITHUB_OIDC_ISSUER,
    aud: NPM_OIDC_AUDIENCE,
    sub: 'repo:NetCore-Technologies/FORGE:ref:refs/tags/v0.1.1',
    repository: expected.repository,
    repository_owner: 'NetCore-Technologies',
    ref: expected.ref,
    ref_type: 'tag',
    event_name: 'push',
    workflow_ref: expected.repository + '/' + expected.workflowFile + '@' + expected.ref,
    runner_environment: 'github-hosted',
    iat: now - 10,
    nbf: now - 10,
    exp: now + 300,
  };
}

function createSignedToken(claims, privateKey, kid = 'forge-test-key') {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const content = header + '.' + payload;
  const signature = sign('RSA-SHA256', Buffer.from(content), privateKey).toString('base64url');
  return content + '.' + signature;
}

function fakeFetch(token, publicJwk) {
  return async (url, options = {}) => {
    const target = String(url);
    if (target === GITHUB_OIDC_JWKS_URL) {
      return {
        ok: true,
        text: async () => JSON.stringify({ keys: [{ ...publicJwk, kid: 'forge-test-key', use: 'sig', alg: 'RS256' }] }),
      };
    }
    if (target.startsWith('https://unit.actions.githubusercontent.com/1/idtoken/request')) {
      assert.equal(options.headers.Authorization, 'Bearer request-token');
      const parsed = new URL(target);
      assert.equal(parsed.searchParams.get('audience'), NPM_OIDC_AUDIENCE);
      return { ok: true, text: async () => JSON.stringify({ value: token }) };
    }
    throw new Error('Unexpected OIDC test URL: ' + target);
  };
}

test('GitHub OIDC claims require npm audience and exact signed-tag workflow identity', () => {
  const now = 1795900000;
  assert.deepEqual(inspectGitHubOidcClaims(validClaims(now), { ...expected, nowSeconds: now }), []);
  const wrongAudience = { ...validClaims(now), aud: 'https://github.com/actions' };
  assert.ok(inspectGitHubOidcClaims(wrongAudience, { ...expected, nowSeconds: now }).some((message) => message.includes('audience')));
  const wrongWorkflow = { ...validClaims(now), workflow_ref: 'NetCore-Technologies/FORGE/.github/workflows/ci.yml@' + expected.ref };
  assert.ok(inspectGitHubOidcClaims(wrongWorkflow, { ...expected, nowSeconds: now }).some((message) => message.includes('workflow_ref')));
  const wrongRunner = { ...validClaims(now), runner_environment: 'self-hosted' };
  assert.ok(inspectGitHubOidcClaims(wrongRunner, { ...expected, nowSeconds: now }).some((message) => message.includes('GitHub-hosted')));
  const expired = { ...validClaims(now), exp: now - 61 };
  assert.ok(inspectGitHubOidcClaims(expired, { ...expected, nowSeconds: now }).some((message) => message.includes('expired')));
});

test('GitHub OIDC permits manual dispatch only for the exact versioned tag and configured workflow', () => {
  const now = 1795900000;
  const dispatched = { ...validClaims(now), event_name: 'workflow_dispatch' };
  assert.deepEqual(inspectGitHubOidcClaims(dispatched, { ...expected, nowSeconds: now }), []);

  const branchDispatch = {
    ...dispatched,
    ref: 'refs/heads/main',
    ref_type: 'branch',
    sub: 'repo:NetCore-Technologies/FORGE:ref:refs/heads/main',
    workflow_ref: expected.repository + '/' + expected.workflowFile + '@refs/heads/main',
  };
  assert.ok(inspectGitHubOidcClaims(branchDispatch, { ...expected, nowSeconds: now })
    .some((message) => message.includes('exact versioned release tag')));
  assert.ok(inspectGitHubOidcClaims({ ...dispatched, event_name: 'pull_request' }, { ...expected, nowSeconds: now })
    .some((message) => message.includes('push or workflow_dispatch')));
  assert.ok(inspectGitHubOidcClaims({ ...dispatched, ref: 'refs/tags/v0.0.1-evil' }, { ...expected, nowSeconds: now })
    .some((message) => message.includes('exact versioned release tag')));
});

test('GitHub OIDC verifier validates signed workflow_dispatch JWTs for an exact release tag', async () => {
  const now = 1795900000;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const token = createSignedToken({ ...validClaims(now), event_name: 'workflow_dispatch' }, privateKey);
  const report = await verifyGitHubOidcToken({
    ...expected,
    nowSeconds: now,
    requestUrl: 'https://unit.actions.githubusercontent.com/1/idtoken/request?api-version=2020-01-01',
    requestToken: 'request-token',
    fetchImpl: fakeFetch(token, publicKey.export({ format: 'jwk' })),
  });
  assert.equal(report.ok, true);
  assert.equal(report.ref, expected.ref);
});

test('GitHub OIDC request endpoint must be a trusted HTTPS actions token endpoint', async () => {
  await assert.rejects(
    requestGitHubOidcToken({
      requestUrl: 'https://attacker.example/idtoken/request',
      requestToken: 'request-token',
    }),
    /trusted GitHub-hosted/,
  );
  await assert.rejects(
    requestGitHubOidcToken({
      requestUrl: 'http://unit.actions.githubusercontent.com/1/idtoken/request',
      requestToken: 'request-token',
    }),
    /trusted GitHub-hosted/,
  );
});

test('GitHub OIDC verifier validates RS256 signature, audience and repository workflow identity', async () => {
  const now = 1795900000;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' });
  const token = createSignedToken(validClaims(now), privateKey);
  const report = await verifyGitHubOidcToken({
    ...expected,
    nowSeconds: now,
    requestUrl: 'https://unit.actions.githubusercontent.com/1/idtoken/request?api-version=2020-01-01',
    requestToken: 'request-token',
    fetchImpl: fakeFetch(token, publicJwk),
  });
  assert.equal(report.ok, true);
  assert.equal(report.audience, NPM_OIDC_AUDIENCE);
  assert.equal(report.repository, expected.repository);
  assert.equal(report.workflowRef, expected.repository + '/' + expected.workflowFile + '@' + expected.ref);
  assert.equal(Object.hasOwn(report, 'token'), false);
});

test('GitHub OIDC verifier rejects a token whose JWT signature has been modified', async () => {
  const now = 1795900000;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const token = createSignedToken(validClaims(now), privateKey);
  const [header, payload, signature] = token.split('.');
  const changed = header + '.' + payload + '.' + (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
  await assert.rejects(
    verifyGitHubOidcToken({
      ...expected,
      nowSeconds: now,
      requestUrl: 'https://unit.actions.githubusercontent.com/1/idtoken/request',
      requestToken: 'request-token',
      fetchImpl: fakeFetch(changed, publicKey.export({ format: 'jwk' })),
    }),
    /signature verification failed/,
  );
});

test('GitHub OIDC verifier rejects missing or ambiguous JWKS signing keys', async () => {
  const now = 1795900000;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const token = createSignedToken(validClaims(now), privateKey);
  const publicJwk = publicKey.export({ format: 'jwk' });
  const noKeyFetch = async (url, options = {}) => {
    if (String(url) === GITHUB_OIDC_JWKS_URL) return { ok: true, text: async () => JSON.stringify({ keys: [{ kid: 'different-key', kty: 'RSA', use: 'sig', alg: 'RS256' }] }) };
    return fakeFetch(token, publicJwk)(url, options);
  };
  await assert.rejects(
    verifyGitHubOidcToken({
      ...expected,
      nowSeconds: now,
      requestUrl: 'https://unit.actions.githubusercontent.com/1/idtoken/request',
      requestToken: 'request-token',
      fetchImpl: noKeyFetch,
    }),
    /key ID is missing or ambiguous/,
  );
});
