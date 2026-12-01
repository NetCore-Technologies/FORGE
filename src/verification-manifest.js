import { lstatSync } from 'node:fs';
import path from 'node:path';

const PROFILES = new Set(['quick', 'standard', 'release']);
const PROFILE_NAMES = [...PROFILES];
const SCRIPT_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const CHECK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CHECK_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/;
const PLATFORM_NAMES = new Set([
  'aix', 'darwin', 'freebsd', 'linux', 'openbsd', 'sunos', 'win32',
]);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' must be an object.');
  }
  return value;
}

function uniqueStringList(value, label, pattern, maximum) {
  if (!Array.isArray(value) || value.length > maximum) {
    throw new TypeError(label + ' must be an array with no more than ' + maximum + ' entries.');
  }
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== 'string' || !pattern.test(entry) || seen.has(entry)) {
      throw new TypeError(label + ' must contain valid, unique values.');
    }
    seen.add(entry);
  }
  return [...value];
}

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 240
    || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    throw new TypeError('Manifest condition paths must be bounded relative paths using forward slashes.');
  }
  const parts = value.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new TypeError('Manifest condition paths must not contain empty, dot or parent segments.');
  }
  return parts;
}

function pathExistsWithoutSymlinks(projectRoot, relativePath) {
  const parts = safeRelativePath(relativePath);
  let current = path.resolve(projectRoot);
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    let info;
    try { info = lstatSync(current); } catch (cause) {
      if (cause?.code === 'ENOENT' || cause?.code === 'ENOTDIR') return false;
      throw cause;
    }
    if (info.isSymbolicLink()) return false;
    if (index < parts.length - 1 && !info.isDirectory()) return false;
  }
  return true;
}

function evaluateCondition(projectRoot, value) {
  if (value === undefined) return { enabled: true, skipReason: null, condition: null };
  const condition = object(value, 'A manifest check when condition');
  const supported = new Set(['exists', 'allExists', 'anyExists', 'platforms']);
  const unexpected = Object.keys(condition).filter((key) => !supported.has(key));
  if (unexpected.length) {
    throw new TypeError('Unsupported manifest condition field(s): ' + unexpected.join(', '));
  }
  if (!Object.keys(condition).length) throw new TypeError('A manifest when condition must not be empty.');

  const checks = [];
  const normalized = {};
  if (condition.exists !== undefined) {
    safeRelativePath(condition.exists);
    normalized.exists = condition.exists;
    checks.push(() => pathExistsWithoutSymlinks(projectRoot, condition.exists));
  }
  if (condition.allExists !== undefined) {
    const paths = uniqueStringList(condition.allExists, 'when.allExists', /^.+$/, 20);
    if (!paths.length) throw new TypeError('when.allExists must contain at least one path.');
    for (const item of paths) safeRelativePath(item);
    normalized.allExists = paths;
    checks.push(() => paths.every((item) => pathExistsWithoutSymlinks(projectRoot, item)));
  }
  if (condition.anyExists !== undefined) {
    const paths = uniqueStringList(condition.anyExists, 'when.anyExists', /^.+$/, 20);
    if (!paths.length) throw new TypeError('when.anyExists must contain at least one path.');
    for (const item of paths) safeRelativePath(item);
    normalized.anyExists = paths;
    checks.push(() => paths.some((item) => pathExistsWithoutSymlinks(projectRoot, item)));
  }
  if (condition.platforms !== undefined) {
    const platforms = uniqueStringList(condition.platforms, 'when.platforms', /^[a-z0-9]+$/, 7);
    if (!platforms.length || platforms.some((item) => !PLATFORM_NAMES.has(item))) {
      throw new TypeError('when.platforms must contain supported Node.js platform identifiers.');
    }
    normalized.platforms = platforms;
    checks.push(() => platforms.includes(process.platform));
  }
  const matches = checks.every((check) => check());
  return {
    enabled: matches,
    skipReason: matches ? null : 'Manifest condition did not match this workspace or platform.',
    condition: normalized,
  };
}

function topologicallyOrder(steps) {
  const byName = new Map();
  for (const step of steps) {
    if (!step || typeof step.name !== 'string' || !CHECK_NAME.test(step.name) || byName.has(step.name)) {
      throw new TypeError('Verification check names must be valid and unique before dependency ordering.');
    }
    byName.set(step.name, step);
  }
  const dependencies = new Map();
  for (const step of steps) {
    const names = step.dependsOn === undefined ? [] : uniqueStringList(
      step.dependsOn, step.name + '.dependsOn', CHECK_NAME, 100,
    );
    for (const dependency of names) {
      if (!byName.has(dependency)) {
        throw new Error('Verification check ' + step.name + ' depends on unknown check ' + dependency + '.');
      }
      if (dependency === step.name) throw new Error('Verification check ' + step.name + ' cannot depend on itself.');
    }
    dependencies.set(step.name, names);
    if (names.length) step.dependsOn = names;
  }

  const pending = [...steps];
  const ordered = [];
  const completed = new Set();
  while (pending.length) {
    const readyIndex = pending.findIndex((step) => (
      dependencies.get(step.name).every((name) => completed.has(name))
    ));
    if (readyIndex < 0) {
      throw new Error('Verification manifest dependencies contain a cycle.');
    }
    const [step] = pending.splice(readyIndex, 1);
    ordered.push(step);
    completed.add(step.name);
  }
  return ordered;
}

export function extendVerificationSteps({
  projectRoot,
  manifest,
  steps,
  profile,
  command,
  platform = process.platform,
}) {
  if (!Array.isArray(steps)) throw new TypeError('Detected verification steps must be an array.');
  if (!PROFILES.has(profile)) throw new TypeError('Verification profile must be quick, standard or release.');
  const packageScripts = manifest?.scripts && typeof manifest.scripts === 'object'
    && !Array.isArray(manifest.scripts) ? manifest.scripts : {};
  const forgeConfig = manifest?.forge;
  if (forgeConfig === undefined) return topologicallyOrder([...steps]);
  object(forgeConfig, 'package.json forge configuration');
  const verification = forgeConfig.verification;
  if (verification === undefined) return topologicallyOrder([...steps]);
  object(verification, 'package.json forge.verification');

  const allowedFields = new Set(['checks', 'commandAllowlist', 'requireApproval']);
  const unexpected = Object.keys(verification).filter((key) => !allowedFields.has(key));
  if (unexpected.length) {
    throw new TypeError('Unsupported forge.verification field(s): ' + unexpected.join(', '));
  }
  if (verification.requireApproval !== undefined && typeof verification.requireApproval !== 'boolean') {
    throw new TypeError('forge.verification.requireApproval must be a boolean.');
  }
  const checks = verification.checks === undefined ? [] : verification.checks;
  if (!Array.isArray(checks) || checks.length > 100) {
    throw new TypeError('forge.verification.checks must be an array of at most 100 checks.');
  }
  const allowlistConfig = verification.commandAllowlist === undefined
    ? {} : object(verification.commandAllowlist, 'forge.verification.commandAllowlist');
  const unexpectedProfiles = Object.keys(allowlistConfig).filter((name) => !PROFILES.has(name));
  if (unexpectedProfiles.length) {
    throw new TypeError('Unsupported command allowlist profile(s): ' + unexpectedProfiles.join(', '));
  }
  const profileAllowlist = uniqueStringList(
    allowlistConfig[profile] === undefined ? [] : allowlistConfig[profile],
    'commandAllowlist.' + profile,
    SCRIPT_NAME,
    100,
  );

  const names = new Set(steps.map((step) => step.name));
  const custom = [];
  const ids = new Set();
  for (const input of checks) {
    object(input, 'A forge verification check');
    const supported = new Set(['id', 'script', 'profiles', 'dependsOn', 'when']);
    const unknown = Object.keys(input).filter((key) => !supported.has(key));
    if (unknown.length) {
      throw new TypeError('Unsupported manifest check field(s): ' + unknown.join(', '));
    }
    if (typeof input.id !== 'string' || !CHECK_ID.test(input.id) || ids.has(input.id)) {
      throw new TypeError('Manifest check IDs must be valid and unique.');
    }
    ids.add(input.id);
    if (typeof input.script !== 'string' || !SCRIPT_NAME.test(input.script)
      || typeof packageScripts[input.script] !== 'string' || !packageScripts[input.script].trim()) {
      throw new TypeError('Manifest check ' + input.id + ' must reference a non-empty package.json script.');
    }
    const profiles = input.profiles === undefined ? PROFILE_NAMES
      : uniqueStringList(input.profiles, 'Manifest check ' + input.id + '.profiles', /^[a-z]+$/, 3);
    if (!profiles.length || profiles.some((name) => !PROFILES.has(name))) {
      throw new TypeError('Manifest check ' + input.id + ' profiles must be quick, standard or release.');
    }
    if (!profiles.includes(profile)) continue;
    if (!profileAllowlist.includes(input.script)) {
      throw new Error('Manifest check ' + input.id + ' is not allowed for the ' + profile
        + ' profile. Add its script to forge.verification.commandAllowlist.' + profile + '.');
    }
    const name = 'manifest:' + input.id;
    if (names.has(name)) throw new Error('Manifest check name conflicts with an existing check: ' + name);
    names.add(name);
    const dependsOn = input.dependsOn === undefined ? []
      : uniqueStringList(input.dependsOn, 'Manifest check ' + input.id + '.dependsOn', CHECK_NAME, 20);
    const condition = evaluateCondition(projectRoot, input.when);
    custom.push({
      adapter: 'manifest',
      name,
      command,
      args: ['run', input.script],
      shell: platform === 'win32' && !command.toLowerCase().endsWith('.exe'),
      timeoutMs: 120_000,
      dependsOn,
      enabled: condition.enabled,
      ...(condition.skipReason ? { skipReason: condition.skipReason } : {}),
      ...(condition.condition ? { condition: condition.condition } : {}),
    });
  }

  return topologicallyOrder([...steps, ...custom]);
}


/**
 * Select checks by name while retaining every prerequisite required by a selected
 * check. The returned steps stay in their original manifest order.
 */
export function selectVerificationSteps(steps, names = null) {
  if (!Array.isArray(steps) || steps.length > 500) {
    throw new TypeError('Verification steps must be an array containing no more than 500 checks.');
  }
  const byName = new Map();
  for (const step of steps) {
    if (!step || typeof step.name !== 'string' || !CHECK_NAME.test(step.name) || byName.has(step.name)) {
      throw new TypeError('Verification check names must be valid and unique before selection.');
    }
    byName.set(step.name, step);
  }
  const requested = names === null || names === undefined
    ? [...byName.keys()]
    : names;
  if (!Array.isArray(requested) || requested.length < 1 || requested.length > 500
    || requested.some((name) => typeof name !== 'string' || !CHECK_NAME.test(name))
    || new Set(requested).size !== requested.length) {
    throw new TypeError('Selected verification checks must be a unique list of 1–500 valid check names.');
  }
  const included = new Set();
  const visiting = new Set();
  const include = (name) => {
    if (!byName.has(name)) {
      throw new Error('Selected verification check is not in the inferred plan or is unavailable: ' + name + '.');
    }
    if (included.has(name)) return;
    if (visiting.has(name)) throw new Error('Verification dependencies contain a cycle at ' + name + '.');
    visiting.add(name);
    const dependencies = byName.get(name).dependsOn || [];
    if (!Array.isArray(dependencies) || dependencies.length > 100
      || dependencies.some((dependency) => typeof dependency !== 'string')
      || new Set(dependencies).size !== dependencies.length) {
      throw new Error('Verification dependencies for ' + name + ' are invalid.');
    }
    for (const dependency of dependencies) include(dependency);
    visiting.delete(name);
    included.add(name);
  };
  for (const name of requested) include(name);
  return steps.filter((step) => included.has(step.name));
}
