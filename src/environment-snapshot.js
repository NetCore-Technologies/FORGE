import { createHash } from 'node:crypto';
import os from 'node:os';

const MAX_VARIABLES = 512;
const MAX_VALUE_BYTES = 4096;
const HASHABLE_VARIABLES = new Set([
  'ci', 'node_env', 'tz', 'lang', 'lc_all', 'term', 'force_color',
  'no_color', 'git_terminal_prompt', 'pip_disable_pip_version_check',
  'uv_no_progress', 'npm_config_audit', 'npm_config_fund',
]);
const SENSITIVE_NAME = /(token|secret|pass(?:word|wd)?|credential|private|api.?key|access.?key|auth|cookie|session|cert|signing)/i;
const SENSITIVE_VALUE = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:bearer|basic)\s+[^\s]+|:\/\/[^/@\s]+:[^/@\s]+@)/i;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const COMPONENT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const HASH = /^sha256:[a-f0-9]{64}$/;
const VALUE_HASH = /^[a-f0-9]{64}$/;
const REDACTION_REASONS = new Set([
  'sensitive-name', 'not-allowlisted', 'sensitive-value',
  'value-too-large', 'unsupported-value',
]);

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function boundedRuntimeText(value, label, maximum = 96) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum
    || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError('Environment snapshot ' + label + ' is invalid.');
  }
  return value.trim();
}

function runtimeDetails(runtime) {
  const selected = runtime || {
    node: process.versions.node,
    platform: process.platform,
    architecture: process.arch,
    osType: os.type(),
    osRelease: os.release(),
    components: process.versions,
  };
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)) {
    throw new TypeError('Environment snapshot runtime must be an object.');
  }
  const components = {};
  const supplied = selected.components || {};
  if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)) {
    throw new TypeError('Environment snapshot runtime components must be an object.');
  }
  const tolerateOptionalComponents = runtime === undefined || runtime === null;
  for (const name of Object.keys(supplied).sort().slice(0, 32)) {
    if (!COMPONENT_NAME.test(name)) continue;
    const component = supplied[name];
    const valid = typeof component === 'string' && component.trim().length > 0
      && component.length <= 64 && !/[\\u0000-\\u001f\\u007f]/.test(component);
    // Node's optional build-component versions differ across distributions. Keep
    // valid values only; core runtime fields remain mandatory and strictly checked.
    if (!valid && tolerateOptionalComponents) continue;
    components[name] = boundedRuntimeText(component, 'runtime component ' + name, 64);
  }
  return {
    node: boundedRuntimeText(selected.node, 'Node.js version', 40),
    platform: boundedRuntimeText(selected.platform, 'platform', 24),
    architecture: boundedRuntimeText(selected.architecture, 'architecture', 24),
    osType: boundedRuntimeText(selected.osType, 'operating-system type', 40),
    osRelease: boundedRuntimeText(selected.osRelease, 'operating-system release', 96),
    components,
  };
}

function snapshotBody(value) {
  const runtime = runtimeDetails(value.runtime);
  if (!Number.isSafeInteger(value.variableCount) || value.variableCount < 0
    || typeof value.truncated !== 'boolean'
    || !Array.isArray(value.variables) || value.variables.length > MAX_VARIABLES) {
    throw new TypeError('Environment snapshot variable metadata is invalid.');
  }
  const seen = new Set();
  const variables = value.variables.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.name !== 'string' || !VARIABLE_NAME.test(entry.name)
      || seen.has(entry.name) || entry.present !== true) {
      throw new TypeError('Environment snapshot contains an invalid variable record.');
    }
    seen.add(entry.name);
    if (entry.redacted === true) {
      if (!REDACTION_REASONS.has(entry.reason)) {
        throw new TypeError('Environment snapshot contains an unsupported redaction reason.');
      }
      return { name: entry.name, present: true, redacted: true, reason: entry.reason };
    }
    if (typeof entry.valueSha256 !== 'string' || !VALUE_HASH.test(entry.valueSha256)) {
      throw new TypeError('Environment snapshot contains an invalid variable digest.');
    }
    return { name: entry.name, present: true, valueSha256: entry.valueSha256 };
  }).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  if (value.variableCount < variables.length) {
    throw new TypeError('Environment snapshot variable count is inconsistent.');
  }
  return {
    schemaVersion: 1,
    runtime,
    variableCount: value.variableCount,
    truncated: value.truncated,
    variables,
  };
}

/**
 * Create a stable runtime/environment fingerprint without exporting raw values.
 * Only an explicit allowlist of behavioural settings gets a one-way digest.
 * All other values are represented by presence and a redaction reason.
 */
export function createEnvironmentSnapshot({ env = process.env, runtime } = {}) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    throw new TypeError('Environment snapshot env must be an object.');
  }
  const names = Object.keys(env).filter((name) => VARIABLE_NAME.test(name)).sort();
  const variables = names.slice(0, MAX_VARIABLES).map((name) => {
    const value = env[name];
    const lower = name.toLowerCase();
    const redact = (reason) => ({ name, present: true, redacted: true, reason });
    if (SENSITIVE_NAME.test(name)) return redact('sensitive-name');
    if (!HASHABLE_VARIABLES.has(lower)) return redact('not-allowlisted');
    if (typeof value !== 'string') return redact('unsupported-value');
    if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) return redact('value-too-large');
    if (SENSITIVE_VALUE.test(value)) return redact('sensitive-value');
    return { name, present: true, valueSha256: sha256(value) };
  });
  const body = snapshotBody({
    runtime: runtimeDetails(runtime),
    variableCount: names.length,
    truncated: names.length > MAX_VARIABLES,
    variables,
  });
  return { ...body, fingerprint: 'sha256:' + sha256(JSON.stringify(body)) };
}

/**
 * Validate and rebuild an external snapshot using only safe fields.
 * The digest is recomputed; extra values and altered metadata are rejected.
 */
export function sanitizeEnvironmentSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.schemaVersion !== 1 || typeof value.fingerprint !== 'string'
    || !HASH.test(value.fingerprint)) return null;
  try {
    const body = snapshotBody(value);
    const fingerprint = 'sha256:' + sha256(JSON.stringify(body));
    if (fingerprint !== value.fingerprint) return null;
    return { ...body, fingerprint };
  } catch {
    return null;
  }
}
