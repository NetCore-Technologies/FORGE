import {
  closeSync, constants, fstatSync, lstatSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sanitizeDiagnosticText } from './trace-analysis.js';

const CONFIG_DIRECTORY = '.forge';
const CONFIG_FILE = 'config.json';
const MAX_CONFIG_BYTES = 128 * 1024;
const MAX_ALLOWLIST_ENTRIES = 64;
const MAX_VALUE_BYTES = 8192;
const MAX_ENVIRONMENT_BYTES = 128 * 1024;
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const BLOCKED_NAME = /^(?:NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV|IFS|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_.*|GCONV_PATH|PERL5OPT|RUBYOPT)$/i;
const SENSITIVE_NAME = /(token|secret|pass(?:word|wd)?|credential|private|api.?key|access.?key|auth|cookie|session)/i;
const BASELINE_NAMES = Object.freeze([
  'PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM',
  'COLORTERM', 'CI', 'NO_COLOR', 'FORCE_COLOR',
]);

function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' must be an object.');
  }
  return value;
}

export function normalizeEnvironmentAllowlist(value) {
  if (!Array.isArray(value) || value.length > MAX_ALLOWLIST_ENTRIES) {
    throw new TypeError('environmentAllowlist must contain no more than 64 variable names.');
  }
  const seen = new Set();
  return value.map((name) => {
    if (typeof name !== 'string' || !NAME_PATTERN.test(name) || BLOCKED_NAME.test(name)) {
      throw new TypeError('environmentAllowlist contains an invalid or execution-sensitive variable name.');
    }
    const normalized = name.toUpperCase();
    if (seen.has(normalized)) throw new TypeError('environmentAllowlist contains a duplicate variable name: ' + name + '.');
    seen.add(normalized);
    return name;
  });
}

function readWorkspaceConfig(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
    throw new TypeError('projectRoot must be a non-empty path.');
  }
  const root = path.resolve(projectRoot);
  const directory = path.join(root, CONFIG_DIRECTORY);
  const file = path.join(directory, CONFIG_FILE);
  try {
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('.forge must be a real directory before environment policy can be read.');
    }
  } catch (cause) {
    if (cause?.code === 'ENOENT') return { root, directory, file, config: null };
    throw cause;
  }
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  } catch (cause) {
    if (cause?.code === 'ENOENT') return { root, directory, file, config: null };
    throw cause;
  }
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) {
      throw new Error('FORGE configuration must be a regular file no larger than 128 KiB.');
    }
    const config = JSON.parse(readFileSync(descriptor, 'utf8'));
    record(config, 'FORGE configuration');
    if (![1, 2].includes(config.version)) throw new Error('FORGE configuration version is unsupported.');
    if (config.version === 2) record(config.verification, 'FORGE verification configuration');
    return { root, directory, file, config };
  } finally {
    closeSync(descriptor);
  }
}

export function getProjectEnvironmentAllowlist(projectRoot) {
  const { config } = readWorkspaceConfig(projectRoot);
  if (!config || config.version !== 2) return [];
  const configured = config.verification.environmentAllowlist;
  return configured === undefined ? [] : normalizeEnvironmentAllowlist(configured);
}

export function updateProjectEnvironmentAllowlist(projectRoot, value) {
  const workspace = readWorkspaceConfig(projectRoot);
  if (!workspace.config) throw new Error('FORGE is not initialised in this workspace; run forge init first.');
  if (workspace.config.version !== 2) {
    throw new Error('Migrate the workspace configuration with forge config migrate before changing environment policy.');
  }
  const allowlist = normalizeEnvironmentAllowlist(value);
  const config = {
    ...workspace.config,
    verification: { ...workspace.config.verification, environmentAllowlist: allowlist },
  };
  const payload = JSON.stringify(config, null, 2) + '\n';
  if (Buffer.byteLength(payload, 'utf8') > MAX_CONFIG_BYTES) {
    throw new RangeError('FORGE configuration exceeds 128 KiB.');
  }
  const temporary = path.join(workspace.directory, 'config.' + process.pid + '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(temporary, workspace.file);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* Preserve the original write error. */ }
    throw cause;
  }
  return allowlist;
}

function findEnvironmentKey(environment, name, caseInsensitive) {
  if (Object.hasOwn(environment, name)) return name;
  if (!caseInsensitive) return null;
  const target = name.toLowerCase();
  return Object.keys(environment).find((key) => key.toLowerCase() === target) || null;
}

/** Construct a bounded child environment from OS defaults and explicit project additions. */
export function createVerificationEnvironment(projectRoot, parentEnvironment = process.env, {
  platform = process.platform,
} = {}) {
  record(parentEnvironment, 'parent environment');
  const additional = getProjectEnvironmentAllowlist(projectRoot);
  const allowed = [...new Set([...BASELINE_NAMES, ...additional])];
  const caseInsensitive = platform === 'win32';
  const environment = Object.create(null);
  let totalBytes = 0;
  for (const name of allowed) {
    if (BLOCKED_NAME.test(name)) continue;
    const sourceName = findEnvironmentKey(parentEnvironment, name, caseInsensitive);
    if (!sourceName) continue;
    const value = parentEnvironment[sourceName];
    if (typeof value !== 'string' || value.includes('\0')) continue;
    const size = Buffer.byteLength(value, 'utf8');
    if (size > MAX_VALUE_BYTES || totalBytes + size > MAX_ENVIRONMENT_BYTES) continue;
    environment[name] = value;
    totalBytes += size;
  }
  return environment;
}

export function redactExecutionSecrets(value, environment) {
  if (typeof value !== 'string') return '';
  let output = value;
  if (environment && typeof environment === 'object' && !Array.isArray(environment)) {
    for (const [name, secret] of Object.entries(environment)) {
      if (!SENSITIVE_NAME.test(name) || typeof secret !== 'string' || secret.length < 4) continue;
      output = output.split(secret).join('[REDACTED ' + name + ']');
    }
  }
  return sanitizeDiagnosticText(output, 4000);
}

export const DEFAULT_VERIFICATION_ENVIRONMENT = BASELINE_NAMES;
