import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { ReadableStream } from 'node:stream/web';
import {
  checkNpmRegistryAvailability,
  inspectRegistryMetadata,
  inspectNpmPublicationGuard,
} from '../scripts/check-registry-availability.js';

const PACKAGE = '@netcore-technologies/forge';
const VERSION = '0.1.0';
const metadata = (versions = {}) => ({ name: PACKAGE, versions });

test('registry metadata treats a missing public package record or unused version as version-free', () => {
  const missing = inspectRegistryMetadata({ packageName: PACKAGE, version: VERSION, status: 404 });
  assert.equal(missing.available, true);
  assert.equal(missing.publishAccessVerified, false);
  assert.match(missing.note, /permissions are not verified/);
  assert.equal(inspectRegistryMetadata({
    packageName: PACKAGE, version: VERSION, status: 200, metadata: metadata({ '0.0.9': {} }),
  }).available, true);
});

test('registry metadata blocks an already published version but permits a new one', () => {
  const result = inspectRegistryMetadata({
    packageName: PACKAGE, version: VERSION, status: 200, metadata: metadata({ [VERSION]: {} }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.available, false);
  assert.match(result.errors[0], /already exists/);
});

test('registry metadata fails closed for wrong packages, malformed responses and unknown HTTP statuses', () => {
  assert.equal(inspectRegistryMetadata({
    packageName: '@attacker/forge', version: VERSION, status: 404,
  }).ok, false);
  assert.equal(inspectRegistryMetadata({
    packageName: PACKAGE, version: VERSION, status: 200, metadata: { name: PACKAGE },
  }).available, false);
  assert.equal(inspectRegistryMetadata({
    packageName: PACKAGE, version: VERSION, status: 503,
  }).available, false);
});

test('npm publication guard skips an existing immutable version and fails closed on unknown status', () => {
  assert.deepEqual(inspectNpmPublicationGuard({ ok: true, available: true, packageExists: true }), {
    ok: true, alreadyPublished: false, errors: [],
  });
  assert.deepEqual(inspectNpmPublicationGuard({ ok: true, available: false, packageExists: true }), {
    ok: true, alreadyPublished: true, errors: [],
  });
  assert.equal(inspectNpmPublicationGuard({ ok: false, available: false, packageExists: null }).ok, false);
  assert.equal(inspectNpmPublicationGuard({ ok: true, available: false, packageExists: false }).ok, false);
});

test('registry client encodes the scope and returns an unused candidate version', async () => {
  let requested;
  const report = await checkNpmRegistryAvailability({
    version: VERSION,
    fetchImpl: async (url, options) => {
      requested = { url: String(url), options };
      return { status: 200, json: async () => metadata({ '0.0.9': {} }) };
    },
  });
  assert.equal(report.available, true);
  assert.match(requested.url, /%40netcore-technologies%2Fforge$/i);
  assert.equal(requested.options.method, 'GET');
  assert.equal(requested.options.redirect, 'error');
});

test('registry client retries transient statuses and rate limits then fails closed', async () => {
  let count = 0;
  const report = await checkNpmRegistryAvailability({
    version: VERSION, retries: 2, retryDelayMs: 1, sleep: async () => {},
    fetchImpl: async () => { count += 1; return { status: 429 }; },
  });
  assert.equal(count, 3);
  assert.equal(report.ok, false);
  assert.equal(report.available, false);
});

test('registry client retries transient network failures and rejects invalid registry origins', async () => {
  let count = 0;
  const report = await checkNpmRegistryAvailability({
    version: VERSION, retries: 1, retryDelayMs: 1, sleep: async () => {},
    fetchImpl: async () => {
      count += 1;
      if (count === 1) throw new Error('temporary DNS failure');
      return { status: 404 };
    },
  });
  assert.equal(count, 2);
  assert.equal(report.available, true);
  await assert.rejects(() => checkNpmRegistryAvailability({
    version: VERSION, registryUrl: 'http://registry.npmjs.org',
  }), /official HTTPS/);
  await assert.rejects(() => checkNpmRegistryAvailability({
    version: VERSION, registryUrl: 'https://attacker.example',
  }), /official HTTPS/);
});

test('registry client rejects invalid retry and timeout limits', async () => {
  await assert.rejects(() => checkNpmRegistryAvailability({ version: VERSION, retries: 6 }), /between 0 and 5/);
  await assert.rejects(() => checkNpmRegistryAvailability({ version: VERSION, timeoutMs: 100 }), /between 500 and 30000/);
});

test('registry client enforces the metadata byte limit while streaming the response', async () => {
  const oversized = Buffer.alloc(5 * 1024 * 1024 + 1, 0x20);
  const report = await checkNpmRegistryAvailability({
    version: VERSION,
    fetchImpl: async () => ({
      status: 200,
      headers: { get: () => null },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(oversized);
          controller.close();
        },
      }),
    }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.available, false);
  assert.ok(report.errors.some((message) => message.includes('exceeds the 5 MiB response limit')));
});
