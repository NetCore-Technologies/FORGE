import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APT_KEY_INFO_URL,
  checkAptRepositoryStatus,
  evaluateAptKeyMetadata,
  APT_KEYRING_URL,
} from '../src/apt-status.js';

const active = {
  status: 'active',
  keySha256: 'a'.repeat(64),
  keyFingerprint: 'b'.repeat(40),
  keyUrl: APT_KEYRING_URL,
};

test('APT key metadata requires a valid full fingerprint and SHA-256 pin before active status passes', () => {
  assert.equal(evaluateAptKeyMetadata(active).ok, true);
  assert.equal(evaluateAptKeyMetadata({ ...active, keySha256: 'bad' }).state, 'invalid');
  assert.equal(evaluateAptKeyMetadata({ ...active, keyFingerprint: 'bad' }).state, 'invalid');
  assert.equal(evaluateAptKeyMetadata({ ...active, keyUrl: 'https://example.invalid/key.asc' }).state, 'invalid');
});

test('APT active metadata fails when the smoke plan expects the distribution to remain disabled', () => {
  const report = evaluateAptKeyMetadata(active, { expectedState: 'disabled' });
  assert.equal(report.ok, false);
  assert.equal(report.state, 'unexpected-active');
});

test('APT metadata can be verified against the active and disabled expectations over loopback-independent HTTPS', async () => {
  let requestUrl;
  const online = await checkAptRepositoryStatus({
    expectedState: 'active',
    fetchImplementation: async (url, options) => {
      requestUrl = url;
      assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify(active), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.equal(requestUrl, APT_KEY_INFO_URL);
  assert.equal(online.ok, true);
  const pending = await checkAptRepositoryStatus({
    expectedState: 'disabled',
    fetchImplementation: async () => new Response(JSON.stringify({ status: 'pending' }), { status: 200 }),
  });
  assert.equal(pending.ok, true);
  assert.equal(pending.state, 'inactive');
});

test('APT disabled check accepts an unpublished metadata endpoint while active check fails closed', async () => {
  const fetchImplementation = async () => new Response('', { status: 404 });
  assert.equal((await checkAptRepositoryStatus({ expectedState: 'disabled', fetchImplementation })).ok, true);
  assert.equal((await checkAptRepositoryStatus({ expectedState: 'active', fetchImplementation })).ok, false);
});

test('APT status check fails closed on transport, HTTP and timeout errors', async () => {
  const unavailable = await checkAptRepositoryStatus({ fetchImplementation: async () => { throw new Error('offline'); } });
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.state, 'unavailable');
  const serverError = await checkAptRepositoryStatus({
    fetchImplementation: async () => new Response('', { status: 503 }),
  });
  assert.equal(serverError.ok, false);
  assert.equal(serverError.state, 'unavailable');
  assert.throws(() => evaluateAptKeyMetadata(active, { expectedState: 'invalid' }), /expectedState/);
});
