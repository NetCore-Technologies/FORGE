import { randomUUID } from 'node:crypto';

const ALLOWED_HOSTS = new Set([
  'registry.npmjs.org',
  'api.github.com',
  'github.com',
  'netcore-technologies.github.io',
  'ghcr.io',
]);

function assertRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' must be a JSON object.');
  }
}

function validateChecks(checks) {
  if (!Array.isArray(checks) || checks.length < 1 || checks.length > 16) {
    throw new TypeError('Health observation requires between 1 and 16 endpoint checks.');
  }
  const ids = new Set();
  return checks.map((item) => {
    assertRecord(item, 'Health check');
    const allowed = new Set(['id', 'url', 'expectedStatus', 'maxLatencyMs']);
    const unexpected = Object.keys(item).filter((key) => !allowed.has(key));
    if (unexpected.length) throw new TypeError('Unsupported health check field(s): ' + unexpected.join(', '));
    if (typeof item.id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(item.id) || ids.has(item.id)) {
      throw new TypeError('Health check IDs must be unique lowercase identifiers.');
    }
    if (typeof item.url !== 'string' || item.url.length > 2048) {
      throw new TypeError('Health check URL must be a string no longer than 2048 characters.');
    }
    let url;
    try { url = new URL(item.url); }
    catch { throw new TypeError('Health check URL is not a valid absolute URL.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !ALLOWED_HOSTS.has(url.hostname) || url.hash) {
      throw new TypeError('Health check URLs must use HTTPS on an approved FORGE release host without credentials, ports or fragments.');
    }
    if (url.search.length > 512) throw new TypeError('Health check URL query string exceeds the safety limit.');
    const expectedStatus = item.expectedStatus === undefined ? 200 : item.expectedStatus;
    if (!Number.isSafeInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
      throw new RangeError('expectedStatus must be an HTTP status code.');
    }
    const maxLatencyMs = item.maxLatencyMs === undefined ? 5000 : item.maxLatencyMs;
    if (!Number.isSafeInteger(maxLatencyMs) || maxLatencyMs < 100 || maxLatencyMs > 60_000) {
      throw new RangeError('maxLatencyMs must be an integer between 100 and 60000.');
    }
    ids.add(item.id);
    return { id: item.id, url: url.toString(), expectedStatus, maxLatencyMs };
  });
}

export function validateReleaseHealthConfig(config) {
  assertRecord(config, 'Release health configuration');
  const allowed = new Set([
    'schemaVersion', 'observationWindowSeconds', 'intervalSeconds',
    'timeoutMs', 'minimumAvailabilityPercent', 'maximumP95LatencyMs', 'checks',
  ]);
  const unexpected = Object.keys(config).filter((key) => !allowed.has(key));
  if (unexpected.length) throw new TypeError('Unsupported release health option(s): ' + unexpected.join(', '));
  if (config.schemaVersion !== 1) throw new TypeError('Release health configuration schemaVersion must be 1.');
  const observationWindowSeconds = config.observationWindowSeconds === undefined ? 300 : config.observationWindowSeconds;
  const intervalSeconds = config.intervalSeconds === undefined ? 30 : config.intervalSeconds;
  const timeoutMs = config.timeoutMs === undefined ? 8000 : config.timeoutMs;
  const minimumAvailabilityPercent = config.minimumAvailabilityPercent === undefined
    ? 100 : config.minimumAvailabilityPercent;
  const maximumP95LatencyMs = config.maximumP95LatencyMs === undefined
    ? 5000 : config.maximumP95LatencyMs;
  if (!Number.isSafeInteger(observationWindowSeconds) || observationWindowSeconds < 60 || observationWindowSeconds > 21_600) {
    throw new RangeError('observationWindowSeconds must be between 60 and 21600.');
  }
  if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 10 || intervalSeconds > 300
    || intervalSeconds > observationWindowSeconds) {
    throw new RangeError('intervalSeconds must be between 10 and 300 and no longer than the observation window.');
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30_000) {
    throw new RangeError('timeoutMs must be between 500 and 30000.');
  }
  if (!Number.isSafeInteger(minimumAvailabilityPercent)
    || minimumAvailabilityPercent < 90 || minimumAvailabilityPercent > 100) {
    throw new RangeError('minimumAvailabilityPercent must be between 90 and 100.');
  }
  if (!Number.isSafeInteger(maximumP95LatencyMs) || maximumP95LatencyMs < 100 || maximumP95LatencyMs > 60_000) {
    throw new RangeError('maximumP95LatencyMs must be between 100 and 60000.');
  }
  const checks = validateChecks(config.checks);
  const maximumSamples = Math.ceil(observationWindowSeconds / intervalSeconds) * checks.length;
  if (maximumSamples > 2000) {
    throw new RangeError('Observation window and interval would exceed the 2000-sample report budget.');
  }
  return {
    schemaVersion: 1,
    observationWindowSeconds,
    intervalSeconds,
    timeoutMs,
    minimumAvailabilityPercent,
    maximumP95LatencyMs,
    checks,
  };
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * fraction) - 1)];
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Release health observation was cancelled.'));
      return;
    }
    const timer = globalThis.setTimeout(finish, milliseconds);
    function finish() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(new Error('Release health observation was cancelled.'));
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

async function probe(check, fetchImplementation, timeoutMs, now, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = now();
  try {
    const response = await fetchImplementation(check.url, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'application/json, text/plain, */*' },
    });
    if (response.body && typeof response.body.cancel === 'function') {
      await response.body.cancel().catch(() => {});
    }
    const durationMs = Math.max(0, now() - startedAt);
    const passed = response.status === check.expectedStatus && durationMs <= check.maxLatencyMs;
    return {
      checkId: check.id,
      timestamp: new Date(startedAt).toISOString(),
      statusCode: Number.isSafeInteger(response.status) ? response.status : null,
      durationMs,
      passed,
      error: passed ? null : response.status !== check.expectedStatus
        ? 'Expected HTTP ' + check.expectedStatus + ', received ' + response.status + '.'
        : 'Response latency exceeded ' + check.maxLatencyMs + ' ms.',
    };
  } catch (cause) {
    return {
      checkId: check.id,
      timestamp: new Date(startedAt).toISOString(),
      statusCode: null,
      durationMs: Math.max(0, now() - startedAt),
      passed: false,
      error: controller.signal.aborted
        ? (signal?.aborted ? 'Observation cancelled.' : 'Endpoint request timed out.')
        : (cause instanceof Error ? cause.message : String(cause)).slice(0, 400),
    };
  } finally {
    globalThis.clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function observeReleaseHealth({
  config,
  fetchImplementation = globalThis.fetch,
  now = Date.now,
  sleep = delay,
  signal,
  onEvent,
} = {}) {
  const validated = validateReleaseHealthConfig(config);
  if (typeof fetchImplementation !== 'function') throw new TypeError('A fetch implementation is required.');
  if (typeof now !== 'function') throw new TypeError('now must be a function.');
  if (typeof sleep !== 'function') throw new TypeError('sleep must be a function.');
  if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function')) {
    throw new TypeError('signal must be an AbortSignal.');
  }
  if (onEvent !== undefined && typeof onEvent !== 'function') throw new TypeError('onEvent must be a function.');
  const startedAtMs = now();
  const deadline = startedAtMs + validated.observationWindowSeconds * 1000;
  const samples = [];
  let cycles = 0;

  while (now() < deadline && !signal?.aborted) {
    cycles += 1;
    for (const check of validated.checks) {
      if (signal?.aborted) break;
      const sample = await probe(check, fetchImplementation, validated.timeoutMs, now, signal);
      samples.push(sample);
      if (onEvent) {
        try { onEvent({ type: 'release.health.sample', ...sample, completed: samples.length }); }
        catch { /* Observers cannot alter the health result. */ }
      }
    }
    if (signal?.aborted || now() >= deadline) break;
    try {
      await sleep(Math.min(validated.intervalSeconds * 1000, Math.max(0, deadline - now())), signal);
    } catch {
      if (signal?.aborted) break;
      throw new Error('Release health observer delay failed.');
    }
  }

  const results = validated.checks.map((check) => {
    const observations = samples.filter((sample) => sample.checkId === check.id);
    const successful = observations.filter((sample) => sample.passed);
    const latencies = observations.map((sample) => sample.durationMs);
    const availabilityPercent = observations.length
      ? Number((successful.length / observations.length * 100).toFixed(2)) : 0;
    const p95LatencyMs = percentile(latencies, 0.95);
    const passed = observations.length > 0
      && availabilityPercent >= validated.minimumAvailabilityPercent
      && (p95LatencyMs === null || p95LatencyMs <= validated.maximumP95LatencyMs);
    return {
      id: check.id,
      url: check.url,
      observations: observations.length,
      successful: successful.length,
      failed: observations.length - successful.length,
      availabilityPercent,
      p50LatencyMs: percentile(latencies, 0.5),
      p95LatencyMs,
      passed,
    };
  });
  const cancelled = Boolean(signal?.aborted);
  const completedAtMs = now();
  const passed = !cancelled && results.length > 0 && results.every((item) => item.passed);
  return {
    schemaVersion: 1,
    observationId: randomUUID(),
    status: cancelled ? 'cancelled' : passed ? 'healthy' : 'degraded',
    passed,
    repositoryChecks: results.length,
    cycles,
    totalSamples: samples.length,
    startedAt: new Date(startedAtMs).toISOString(),
    completedAt: new Date(completedAtMs).toISOString(),
    durationMs: Math.max(0, completedAtMs - startedAtMs),
    policy: {
      observationWindowSeconds: validated.observationWindowSeconds,
      intervalSeconds: validated.intervalSeconds,
      minimumAvailabilityPercent: validated.minimumAvailabilityPercent,
      maximumP95LatencyMs: validated.maximumP95LatencyMs,
    },
    checks: results,
    samples,
  };
}
