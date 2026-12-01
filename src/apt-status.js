import { Buffer } from 'node:buffer';

export const APT_KEY_INFO_URL = 'https://netcore-technologies.github.io/FORGE/apt/key-info.json';
export const APT_KEYRING_URL = 'https://netcore-technologies.github.io/FORGE/apt/forge-archive-keyring.gpg';
const FINGERPRINT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_BYTES = 64 * 1024;

export function evaluateAptKeyMetadata(metadata, { expectedState = 'active' } = {}) {
  if (!['active', 'disabled'].includes(expectedState)) {
    throw new TypeError('expectedState must be active or disabled.');
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return { ok: false, state: 'invalid', url: APT_KEY_INFO_URL, detail: 'APT key metadata must be a JSON object.', metadata: null };
  }
  if (metadata.status === 'active') {
    const valid = SHA256.test(metadata.keySha256 || '')
      && FINGERPRINT.test(metadata.keyFingerprint || '')
      && metadata.keyUrl === APT_KEYRING_URL;
    if (!valid) {
      return { ok: false, state: 'invalid', url: APT_KEY_INFO_URL, detail: 'Active APT metadata must publish a valid SHA-256 key pin and full fingerprint.', metadata };
    }
    return expectedState === 'active'
      ? { ok: true, state: 'active', url: APT_KEY_INFO_URL, detail: 'Active APT key fingerprint and SHA-256 pin are published.', metadata }
      : { ok: false, state: 'unexpected-active', url: APT_KEY_INFO_URL, detail: 'APT is active but this smoke plan expected public distribution to remain disabled.', metadata };
  }
  if (expectedState === 'disabled') {
    return {
      ok: true,
      state: 'inactive',
      url: APT_KEY_INFO_URL,
      detail: 'APT metadata is not active; public distribution remains disabled.',
      metadata,
    };
  }
  return {
    ok: false,
    state: 'inactive',
    url: APT_KEY_INFO_URL,
    detail: 'APT key metadata does not advertise an active signed repository.',
    metadata,
  };
}

async function readBoundedResponse(response) {
  const length = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(length) && length > MAX_BYTES) throw new Error('APT key metadata response exceeds the size limit.');
  let content;
  if (typeof response.text === 'function') content = await response.text();
  else if (typeof response.json === 'function') content = JSON.stringify(await response.json());
  else throw new Error('APT key metadata response body cannot be read.');
  if (Buffer.byteLength(content, 'utf8') > MAX_BYTES) throw new Error('APT key metadata response exceeds the size limit.');
  return JSON.parse(content);
}

export async function checkAptRepositoryStatus({
  fetchImplementation = globalThis.fetch,
  expectedState = 'active',
  timeoutMs = 5000,
} = {}) {
  if (typeof fetchImplementation !== 'function') throw new TypeError('A fetch implementation is required.');
  if (!['active', 'disabled'].includes(expectedState)) throw new TypeError('expectedState must be active or disabled.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30_000) {
    throw new RangeError('timeoutMs must be an integer between 500 and 30000.');
  }
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImplementation(APT_KEY_INFO_URL, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (response.status === 404 && expectedState === 'disabled') {
      return {
        ok: true, state: 'inactive', url: APT_KEY_INFO_URL,
        detail: 'APT key metadata endpoint is not published; public distribution remains disabled.',
        metadata: null,
      };
    }
    if (!response.ok) throw new Error('APT key metadata endpoint returned HTTP ' + response.status + '.');
    const metadata = await readBoundedResponse(response);
    return evaluateAptKeyMetadata(metadata, { expectedState });
  } catch (cause) {
    return {
      ok: false,
      state: 'unavailable',
      url: APT_KEY_INFO_URL,
      detail: controller.signal.aborted
        ? 'APT key metadata request timed out.'
        : (cause instanceof Error ? cause.message : String(cause)).slice(0, 400),
      metadata: null,
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}
