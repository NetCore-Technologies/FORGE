import test from 'node:test';
import assert from 'node:assert/strict';
import { observeReleaseHealth, validateReleaseHealthConfig } from '../src/release-health.js';

function config(overrides = {}) {
  return {
    schemaVersion: 1,
    observationWindowSeconds: 120,
    intervalSeconds: 60,
    timeoutMs: 1000,
    minimumAvailabilityPercent: 100,
    maximumP95LatencyMs: 1000,
    checks: [
      { id: 'npm-registry', url: 'https://registry.npmjs.org/@netcore-technologies%2Fforge' },
      { id: 'github-release', url: 'https://api.github.com/repos/NetCore-Technologies/FORGE/releases/latest' },
    ],
    ...overrides,
  };
}

test('release health observer polls approved endpoints throughout the configured observation window', async () => {
  let clock = 1_800_000_000_000;
  let requests = 0;
  const events = [];
  const report = await observeReleaseHealth({
    config: config(),
    now: () => clock,
    sleep: async (milliseconds) => { clock += milliseconds; },
    fetchImplementation: async (url, options) => {
      requests += 1;
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.ok(url.startsWith('https://'));
      return new Response('', { status: 200 });
    },
    onEvent: (event) => events.push(event),
  });
  assert.equal(report.status, 'healthy');
  assert.equal(report.passed, true);
  assert.equal(report.cycles, 2);
  assert.equal(report.totalSamples, 4);
  assert.equal(requests, 4);
  assert.equal(events.length, 4);
  assert.ok(report.checks.every((item) => item.availabilityPercent === 100 && item.passed));
});

test('release health observer degrades the release when an endpoint fails its expected status', async () => {
  let clock = 1_800_000_000_000;
  const report = await observeReleaseHealth({
    config: config({ observationWindowSeconds: 60, intervalSeconds: 60, checks: [
      { id: 'github-release', url: 'https://api.github.com/repos/NetCore-Technologies/FORGE/releases/latest' },
    ] }),
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    fetchImplementation: async () => new Response('', { status: 503 }),
  });
  assert.equal(report.status, 'degraded');
  assert.equal(report.passed, false);
  assert.equal(report.checks[0].failed, 1);
  assert.equal(report.checks[0].availabilityPercent, 0);
});

test('release health observer reports transport and endpoint timeout failures as failed samples', async () => {
  let clock = 1_800_000_000_000;
  const report = await observeReleaseHealth({
    config: config({ observationWindowSeconds: 60, intervalSeconds: 60, checks: [
      { id: 'npm-registry', url: 'https://registry.npmjs.org/@netcore-technologies%2Fforge' },
    ] }),
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    fetchImplementation: async () => { throw new Error('connection reset'); },
  });
  assert.equal(report.passed, false);
  assert.equal(report.checks[0].failed, 1);
});

test('release health observer cancels cleanly without reporting a healthy window', async () => {
  const controller = new AbortController();
  controller.abort();
  const report = await observeReleaseHealth({
    config: config(),
    signal: controller.signal,
    now: () => 1_800_000_000_000,
    sleep: async () => {},
    fetchImplementation: async () => new Response('', { status: 200 }),
  });
  assert.equal(report.status, 'cancelled');
  assert.equal(report.passed, false);
  assert.equal(report.totalSamples, 0);
});

test('release health configuration rejects unsafe URLs, duplicate IDs and unbounded windows', () => {
  assert.throws(() => validateReleaseHealthConfig(config({
    checks: [{ id: 'private', url: 'http://127.0.0.1/admin' }],
  })), /HTTPS on an approved/);
  assert.throws(() => validateReleaseHealthConfig(config({
    checks: [
      { id: 'same', url: 'https://api.github.com/repos/NetCore-Technologies/FORGE' },
      { id: 'same', url: 'https://github.com/NetCore-Technologies/FORGE' },
    ],
  })), /unique lowercase/);
  assert.throws(() => validateReleaseHealthConfig(config({ observationWindowSeconds: 99_999 })), /between 60 and 21600/);
  assert.throws(() => validateReleaseHealthConfig(config({
    checks: [{ id: 'redirect', url: 'https://evil.example/redirect' }],
  })), /approved FORGE release host/);
});

test('release health configuration rejects observation plans that exceed the report sample budget', () => {
  assert.throws(() => validateReleaseHealthConfig(config({
    observationWindowSeconds: 21_600,
    intervalSeconds: 10,
    checks: Array.from({ length: 16 }, (_, index) => ({
      id: 'endpoint-' + index,
      url: 'https://api.github.com/repos/NetCore-Technologies/FORGE',
    })),
  })), /2000-sample report budget/);
});
