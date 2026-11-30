import {
  constants, closeSync, fstatSync, lstatSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const CONFIG = path.join('.forge', 'config.json');
const MAX_CONFIG_BYTES = 128 * 1024;
const DEFAULTS = Object.freeze({
  maxConcurrency: 8,
  maxCheckTimeoutSeconds: 1800,
  maxOutputBytes: 2 * 1024 * 1024,
  maxChecksPerRun: 500,
});
const LIMITS = Object.freeze({
  maxConcurrency: [1, 8],
  maxCheckTimeoutSeconds: [1, 1800],
  maxOutputBytes: [1024, 16 * 1024 * 1024],
  maxChecksPerRun: [1, 500],
});

function assertBudget(value, { allowPartial = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('resourceBudget must be an object.');
  }
  const allowed = new Set(Object.keys(DEFAULTS));
  const unexpected = Object.keys(value).filter((key) => !allowed.has(key));
  if (unexpected.length) throw new TypeError('Unsupported resource budget field(s): ' + unexpected.join(', '));
  if (!allowPartial && Object.keys(value).length !== allowed.size) {
    throw new TypeError('resourceBudget must include every supported limit.');
  }
  const normalized = {};
  for (const [key, [minimum, maximum]] of Object.entries(LIMITS)) {
    if (value[key] === undefined && allowPartial) continue;
    const number = value[key];
    if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
      throw new RangeError(key + ' must be an integer between ' + minimum + ' and ' + maximum + '.');
    }
    normalized[key] = number;
  }
  return normalized;
}

function readWorkspaceConfig(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
    throw new TypeError('projectRoot must be a non-empty path.');
  }
  const root = path.resolve(projectRoot);
  const directory = path.join(root, '.forge');
  try {
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('.forge must be a real directory before resource budgets can be read.');
    }
  } catch (cause) {
    if (cause?.code === 'ENOENT') return { root, directory, file: path.join(root, CONFIG), config: null };
    throw cause;
  }
  const file = path.join(root, CONFIG);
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
    if (!config || typeof config !== 'object' || Array.isArray(config) || ![1, 2].includes(config.version)) {
      throw new Error('FORGE resource budgets require a valid version 1 or 2 configuration.');
    }
    if (config.version === 2 && (!config.verification || typeof config.verification !== 'object' || Array.isArray(config.verification))) {
      throw new Error('FORGE verification configuration is invalid.');
    }
    return { root, directory, file, config };
  } finally {
    closeSync(descriptor);
  }
}

export function getProjectResourceBudget(projectRoot) {
  const { config } = readWorkspaceConfig(projectRoot);
  const configured = config?.version === 2 ? config.verification?.resourceBudget : undefined;
  if (configured === undefined) return { ...DEFAULTS };
  return { ...DEFAULTS, ...assertBudget(configured, { allowPartial: true }) };
}

export function updateProjectResourceBudget(projectRoot, changes) {
  const workspace = readWorkspaceConfig(projectRoot);
  if (!workspace.config) {
    throw new Error('FORGE is not initialised in this workspace; run forge init first.');
  }
  if (workspace.config.version !== 2) {
    throw new Error('Migrate the workspace configuration with forge config migrate before changing resource budgets.');
  }
  const patch = assertBudget(changes, { allowPartial: true });
  if (!Object.keys(patch).length) throw new Error('Provide at least one resource budget limit to update.');
  const current = getProjectResourceBudget(projectRoot);
  const next = { ...current, ...patch };
  const config = {
    ...workspace.config,
    verification: {
      ...workspace.config.verification,
      resourceBudget: next,
    },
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
    try { unlinkSync(temporary); } catch { /* No temporary file needs removal. */ }
    throw cause;
  }
  return next;
}

export const DEFAULT_RESOURCE_BUDGET = DEFAULTS;
