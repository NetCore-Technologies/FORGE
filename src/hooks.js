import {
  closeSync, constants, fstatSync, lstatSync, openSync, readFileSync,
} from 'node:fs';
import path from 'node:path';

const MAX_PACKAGE_BYTES = 1024 * 1024;
const MAX_HOOKS_PER_PHASE = 8;
const SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

function readPackageManifest(projectRoot) {
  const filename = path.join(path.resolve(projectRoot), 'package.json');
  let descriptor;
  try {
    descriptor = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  } catch (cause) {
    if (cause?.code === 'ENOENT') return null;
    throw cause;
  }
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > MAX_PACKAGE_BYTES) {
      throw new Error('package.json must be a regular file smaller than 1 MiB to configure verification hooks.');
    }
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(descriptor, 'utf8'));
    } catch (cause) {
      throw new Error('package.json is not valid JSON (' + (cause instanceof Error ? cause.message : String(cause)) + ').');
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new TypeError('package.json must contain a JSON object.');
    }
    return manifest;
  } finally {
    closeSync(descriptor);
  }
}

function packageManager(projectRoot, manifest) {
  const declared = typeof manifest.packageManager === 'string' ? manifest.packageManager.split('@')[0] : null;
  if (declared && ['npm', 'pnpm', 'yarn', 'bun'].includes(declared)) return declared;
  if (['pnpm-lock.yaml', 'pnpm-lock.yml'].some((name) => exists(projectRoot, name))) return 'pnpm';
  if (exists(projectRoot, 'yarn.lock')) return 'yarn';
  if (exists(projectRoot, 'bun.lock') || exists(projectRoot, 'bun.lockb')) return 'bun';
  return 'npm';
}

function exists(projectRoot, filename) {
  try {
    const info = lstatSync(path.join(projectRoot, filename));
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

function namesForPhase(value, phase, scripts) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_HOOKS_PER_PHASE) {
    throw new TypeError('forge.hooks.' + phase + ' must be an array containing at most ' + MAX_HOOKS_PER_PHASE + ' script names.');
  }
  const seen = new Set();
  return value.map((scriptName) => {
    if (typeof scriptName !== 'string' || !SCRIPT_NAME.test(scriptName) || seen.has(scriptName)) {
      throw new TypeError('forge.hooks.' + phase + ' contains an invalid or duplicate package script name.');
    }
    if (typeof scripts[scriptName] !== 'string' || !scripts[scriptName].trim()) {
      throw new Error('forge.hooks.' + phase + ' references missing package.json script "' + scriptName + '".');
    }
    seen.add(scriptName);
    return scriptName;
  });
}

export function discoverVerificationHooks(projectRoot, {
  timeoutSeconds = 120,
} = {}) {
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 1800) {
    throw new RangeError('Hook timeoutSeconds must be between 1 and 1800.');
  }
  const root = path.resolve(projectRoot);
  const manifest = readPackageManifest(root);
  if (!manifest) return { preVerification: [], postVerification: [], total: 0 };
  const scripts = manifest.scripts && typeof manifest.scripts === 'object' && !Array.isArray(manifest.scripts)
    ? manifest.scripts : {};
  const forgeConfig = manifest.forge === undefined ? {} : manifest.forge;
  if (!forgeConfig || typeof forgeConfig !== 'object' || Array.isArray(forgeConfig)) {
    throw new TypeError('package.json forge must be an object.');
  }
  const verificationConfig = forgeConfig.verification === undefined ? {} : forgeConfig.verification;
  if (!verificationConfig || typeof verificationConfig !== 'object' || Array.isArray(verificationConfig)) {
    throw new TypeError('package.json forge.verification must be an object.');
  }
  if (verificationConfig.requireApproval !== undefined && typeof verificationConfig.requireApproval !== 'boolean') {
    throw new TypeError('package.json forge.verification.requireApproval must be a boolean.');
  }
  const requireApproval = verificationConfig.requireApproval === true;
  const hooksConfig = forgeConfig.hooks;
  if (hooksConfig === undefined) {
    return { preVerification: [], postVerification: [], total: 0, requireApproval };
  }
  if (!hooksConfig || typeof hooksConfig !== 'object' || Array.isArray(hooksConfig)) {
    throw new TypeError('package.json forge.hooks must be an object.');
  }
  const manager = packageManager(root, manifest);
  const command = process.platform === 'win32' ? manager + '.cmd' : manager;
  const createSteps = (phase, names) => names.map((scriptName) => ({
    adapter: 'hook',
    name: 'hook:' + phase + ':' + scriptName,
    phase,
    scriptName,
    command,
    args: ['run', scriptName],
    shell: process.platform === 'win32',
    timeoutMs: timeoutSeconds * 1000,
    retryBudget: 0,
  }));
  const preNames = namesForPhase(hooksConfig.preVerification, 'preVerification', scripts);
  const postNames = namesForPhase(hooksConfig.postVerification, 'postVerification', scripts);
  if (preNames.length + postNames.length > MAX_HOOKS_PER_PHASE * 2) {
    throw new RangeError('A workspace may configure at most 16 verification hooks.');
  }
  return {
    preVerification: createSteps('preVerification', preNames),
    postVerification: createSteps('postVerification', postNames),
    total: preNames.length + postNames.length,
    requireApproval,
  };
}
