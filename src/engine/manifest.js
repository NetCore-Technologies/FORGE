import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  readFileSync,
} from 'node:fs';
import path from 'node:path';
import { openNoFollowSync } from '../safe-fs.js';

const MANIFEST_PATH = '.forge/verification-manifest.json';
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_CHECKS = 500;
const MAX_DEPENDENCIES = 50;
const CONDITION_STATUSES = new Set(['passed', 'failed', 'error', 'skipped', 'cancelled']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readManifest(projectRoot) {
  const directory = path.join(projectRoot, '.forge');
  let directoryInfo;
  try {
    directoryInfo = lstatSync(directory);
  } catch (cause) {
    if (cause?.code === 'ENOENT') return null;
    throw cause;
  }
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
    throw new Error('.forge must be a real directory; symbolic links and non-directory paths are not allowed.');
  }
  const file = path.join(projectRoot, MANIFEST_PATH);
  let descriptor;
  try {
    descriptor = openNoFollowSync(file, {
      label: MANIFEST_PATH,
      flags: constants.O_RDONLY,
      symlinkMessage: MANIFEST_PATH + ' must be a regular file, not a symbolic link.',
    });
  } catch (cause) {
    if (cause?.code === 'ENOENT') return null;
    throw cause;
  }
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size < 1 || opened.size > MAX_MANIFEST_BYTES) {
      throw new Error(MANIFEST_PATH + ' must be a bounded regular non-symlink file.');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
      throw new Error(MANIFEST_PATH + ' changed during inspection or exceeded its size limit.');
    }
    try {
      return JSON.parse(bytes.toString('utf8'));
    } catch (cause) {
      throw new Error(MANIFEST_PATH + ' is not valid JSON (' + cause.message + ').');
    }
  } finally {
    closeSync(descriptor);
  }
}

function validateRunWhen(condition, name, dependencies) {
  if (condition === undefined) return undefined;
  if (!isRecord(condition)
    || Object.keys(condition).some((key) => !['check', 'status'].includes(key))
    || typeof condition.check !== 'string'
    || !CONDITION_STATUSES.has(condition.status)) {
    throw new Error('Condition for ' + name + ' must contain only a check name and a supported terminal status.');
  }
  if (!dependencies.includes(condition.check)) {
    throw new Error('Conditional check ' + name + ' must list ' + condition.check + ' in dependsOn.');
  }
  return { check: condition.check, status: condition.status };
}

function assertAcyclic(entries) {
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const visiting = new Set();
  const visited = new Set();
  const visit = (name) => {
    if (visiting.has(name)) throw new Error('Verification manifest contains a dependency cycle at ' + name + '.');
    if (visited.has(name)) return;
    visiting.add(name);
    for (const dependency of byName.get(name).dependsOn) visit(dependency);
    visiting.delete(name);
    visited.add(name);
  };
  for (const entry of entries) visit(entry.name);
}

/**
 * Apply an optional manifest to adapter-discovered checks. The manifest can select,
 * order and sequence checks, but it cannot supply executable commands.
 */
export function applyVerificationManifest(projectRoot, detectedSteps) {
  if (!Array.isArray(detectedSteps) || detectedSteps.length < 1 || detectedSteps.length > MAX_CHECKS) {
    throw new TypeError('Detected verification checks must contain between 1 and 500 steps.');
  }
  const root = path.resolve(projectRoot);
  const manifest = readManifest(root);
  if (manifest === null) {
    return { applied: false, path: MANIFEST_PATH, steps: detectedSteps };
  }
  if (!isRecord(manifest)
    || Object.keys(manifest).some((key) => !['schemaVersion', 'checks'].includes(key))
    || manifest.schemaVersion !== 1
    || !Array.isArray(manifest.checks)
    || manifest.checks.length < 1
    || manifest.checks.length > MAX_CHECKS) {
    throw new Error(MANIFEST_PATH + ' must use schemaVersion 1 and contain 1–500 check entries.');
  }

  const detected = new Map();
  for (const step of detectedSteps) {
    if (!step || typeof step.name !== 'string' || !step.name.trim() || detected.has(step.name)) {
      throw new Error('Detected verification checks must have unique, non-empty names.');
    }
    detected.set(step.name, step);
  }

  const declaredNames = new Set();
  const declared = manifest.checks.map((entry) => {
    if (!isRecord(entry)
      || Object.keys(entry).some((key) => !['name', 'enabled', 'dependsOn', 'runWhen'].includes(key))
      || typeof entry.name !== 'string'
      || !entry.name.trim()
      || entry.name.length > 160
      || /[\u0000-\u001f]/.test(entry.name)) {
      throw new Error('Each verification manifest entry must contain a valid check name and only supported fields.');
    }
    if (declaredNames.has(entry.name)) {
      throw new Error('Verification manifest contains duplicate check ' + entry.name + '.');
    }
    declaredNames.add(entry.name);
    if (!detected.has(entry.name)) {
      throw new Error('Verification manifest references an unavailable adapter check: ' + entry.name + '.');
    }
    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
      throw new Error('enabled must be a boolean for verification check ' + entry.name + '.');
    }
    const dependencies = entry.dependsOn === undefined ? [] : entry.dependsOn;
    if (!Array.isArray(dependencies) || dependencies.length > MAX_DEPENDENCIES
      || dependencies.some((name) => typeof name !== 'string' || !name.trim() || name.length > 160)
      || new Set(dependencies).size !== dependencies.length
      || dependencies.includes(entry.name)) {
      throw new Error('dependsOn for ' + entry.name + ' must be a unique list of up to 50 other check names.');
    }
    return {
      name: entry.name,
      enabled: entry.enabled !== false,
      dependsOn: dependencies,
      runWhen: validateRunWhen(entry.runWhen, entry.name, dependencies),
    };
  });

  const active = declared.filter((entry) => entry.enabled);
  if (!active.length) throw new Error('Verification manifest must enable at least one check.');
  const activeNames = new Set(active.map((entry) => entry.name));
  for (const entry of active) {
    const unavailable = entry.dependsOn.find((name) => !activeNames.has(name));
    if (unavailable) {
      throw new Error('Verification check ' + entry.name + ' depends on disabled or undeclared check ' + unavailable + '.');
    }
  }
  assertAcyclic(active);

  const steps = active.map((entry) => {
    const discovered = detected.get(entry.name);
    return {
      ...discovered,
      ...(entry.dependsOn.length ? { dependsOn: [...entry.dependsOn] } : {}),
      ...(entry.runWhen ? { runWhen: entry.runWhen } : {}),
    };
  });
  return { applied: true, path: MANIFEST_PATH, steps };
}
