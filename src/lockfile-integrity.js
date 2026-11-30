import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';

const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_PACKAGES = 50_000;
const MAX_DEPENDENCIES_PER_PACKAGE = 5_000;
const PACKAGE_NAME = /^(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SRI_LENGTHS = Object.freeze({ sha1: 20, sha256: 32, sha384: 48, sha512: 64 });

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stableObject(value) {
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
}

function sameObject(left, right) {
  return JSON.stringify(stableObject(left)) === JSON.stringify(stableObject(right));
}

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.length > 1024
    || value.startsWith('/') || value.includes('\\')
    || /^[A-Za-z]:/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return false;
  return value.split('/').every((part) => part && part !== '.' && part !== '..');
}

function validatePackageLocation(location) {
  if (location === '') return true;
  if (!safeRelativePath(location)) return false;
  const parts = location.split('/');
  for (let index = 0; index < parts.length; index += 1) {
    if (parts[index] !== 'node_modules') continue;
    const next = parts[index + 1];
    if (!next || next === 'node_modules') return false;
    if (next.startsWith('@')) {
      if (!/^[A-Za-z0-9._~-]+$/.test(next.slice(1))) return false;
      const packagePart = parts[index + 2];
      if (!packagePart || packagePart === 'node_modules' || !/^[A-Za-z0-9._~-]+$/.test(packagePart)) return false;
      index += 2;
    } else {
      if (!/^[A-Za-z0-9._~-]+$/.test(next)) return false;
      index += 1;
    }
  }
  return true;
}

function validateDependencyMap(value, label, errors) {
  if (value === undefined) return {};
  if (!isRecord(value) || Object.keys(value).length > MAX_DEPENDENCIES_PER_PACKAGE) {
    errors.push(label + ' must be a bounded object of package names and version ranges.');
    return {};
  }
  for (const [name, range] of Object.entries(value)) {
    if (!PACKAGE_NAME.test(name) || typeof range !== 'string' || !range.trim()
      || range.length > 512 || /[\u0000-\u001f\u007f]/.test(range)) {
      errors.push(label + ' contains an invalid dependency name or version range: ' + String(name).slice(0, 100) + '.');
    }
  }
  return value;
}

function validateIntegrity(value, label, errors) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) {
    errors.push(label + ' must contain a bounded Subresource Integrity digest.');
    return false;
  }
  const tokens = value.trim().split(/\s+/);
  if (tokens.length > 8) {
    errors.push(label + ' contains too many integrity digests.');
    return false;
  }
  let strongDigest = false;
  let valid = true;
  for (const token of tokens) {
    const match = token.match(/^(sha1|sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})(?:\?[A-Za-z0-9?=,._~-]+)?$/);
    if (!match) {
      errors.push(label + ' contains a malformed integrity token.');
      valid = false;
      continue;
    }
    const algorithm = match[1];
    const encoded = match[2];
    const digest = Buffer.from(encoded, 'base64');
    if (digest.length !== SRI_LENGTHS[algorithm] || digest.toString('base64') !== encoded) {
      errors.push(label + ' contains an incorrectly sized or non-canonical ' + algorithm + ' digest.');
      valid = false;
      continue;
    }
    if (algorithm !== 'sha1') strongDigest = true;
  }
  if (valid && !strongDigest) {
    errors.push(label + ' must include at least one SHA-256, SHA-384 or SHA-512 digest.');
    valid = false;
  }
  return valid;
}

function validateResolved(value, entry, label, errors) {
  if (value === undefined) {
    if (entry.link === true) errors.push(label + ' workspace link is missing its relative target.');
    return;
  }
  if (typeof value !== 'string' || !value.trim() || value.length > 4096
    || /[\u0000-\u001f\u007f]/.test(value)) {
    errors.push(label + ' has an invalid resolved source.');
    return;
  }
  if (value.startsWith('https://')) {
    let url;
    try { url = new URL(value); } catch { url = null; }
    if (!url || !url.hostname || url.username || url.password || url.hash) {
      errors.push(label + ' has an unsafe HTTPS tarball URL.');
    }
    if (typeof entry.integrity !== 'string') {
      errors.push(label + ' uses a remote HTTPS tarball without an integrity digest.');
    }
    return;
  }
  if (value.startsWith('http://')) {
    errors.push(label + ' uses an insecure HTTP tarball URL; use HTTPS.');
    return;
  }
  if (value.startsWith('git+https://') || value.startsWith('git+ssh://')) {
    const source = value.slice(4);
    let url;
    try { url = new URL(source); } catch { url = null; }
    const revision = url?.hash.slice(1) || '';
    if (!url || !url.hostname || url.username && url.protocol === 'https:'
      || url.password || !/^[a-f0-9]{7,64}$/i.test(revision)) {
      errors.push(label + ' Git dependency must use a credential-free URL pinned to a commit hash.');
    }
    return;
  }
  if (value.startsWith('file:')) return;
  if (entry.link === true && safeRelativePath(value)) return;
  errors.push(label + ' uses an unsupported or unsafe resolved source.');
}

function parentPackageLocation(location) {
  const nestedIndex = location.lastIndexOf('/node_modules/');
  if (nestedIndex >= 0) return location.slice(0, nestedIndex);
  if (location.startsWith('node_modules/')) return '';
  const separator = location.lastIndexOf('/');
  return separator >= 0 ? location.slice(0, separator) : '';
}

function resolvePackage(packages, fromLocation, dependencyName) {
  let location = fromLocation;
  while (true) {
    const candidate = location ? location + '/node_modules/' + dependencyName : 'node_modules/' + dependencyName;
    if (Object.hasOwn(packages, candidate)) return candidate;
    if (!location) return null;
    location = parentPackageLocation(location);
  }
}

export function inspectNpmLockfileIntegrity({ manifest, lockfile } = {}) {
  const errors = [];
  if (!isRecord(manifest)) return { errors: ['package.json is missing or is not a JSON object.'], packageCount: 0, dependencyCount: 0 };
  if (!isRecord(lockfile)) return { errors: ['package-lock.json is missing or is not a JSON object.'], packageCount: 0, dependencyCount: 0 };
  if (typeof manifest.name !== 'string' || !PACKAGE_NAME.test(manifest.name)) errors.push('package.json must declare a valid package name.');
  if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) errors.push('package.json must declare a valid semantic version.');
  if (lockfile.name !== manifest.name) errors.push('package-lock.json package name does not match package.json.');
  if (lockfile.version !== manifest.version) errors.push('package-lock.json version does not match package.json.');
  if (lockfile.lockfileVersion !== 3) errors.push('package-lock.json must use lockfileVersion 3.');
  if (lockfile.requires !== undefined && lockfile.requires !== true) errors.push('package-lock.json requires must be true when present.');
  if (!isRecord(lockfile.packages) || Object.keys(lockfile.packages).length < 1
    || Object.keys(lockfile.packages).length > MAX_PACKAGES) {
    errors.push('package-lock.json must contain a bounded packages object with a root package entry.');
    return { errors, packageCount: 0, dependencyCount: 0 };
  }

  const packages = lockfile.packages;
  const root = packages[''];
  if (!isRecord(root)) {
    errors.push('package-lock.json packages[""] root entry is missing or invalid.');
    return { errors, packageCount: 0, dependencyCount: 0 };
  }
  if (root.name !== manifest.name) errors.push('package-lock.json root package name does not match package.json.');
  if (root.version !== manifest.version) errors.push('package-lock.json root package version does not match package.json.');
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const manifestDependencies = validateDependencyMap(manifest[field], 'package.json ' + field, errors);
    const lockDependencies = validateDependencyMap(root[field], 'package-lock.json root ' + field, errors);
    if (!sameObject(manifestDependencies, lockDependencies)) errors.push('package-lock.json root ' + field + ' does not match package.json.');
  }
  if (manifest.license !== undefined && root.license !== undefined && manifest.license !== root.license) {
    errors.push('package-lock.json root license does not match package.json.');
  }
  if (manifest.engines !== undefined && root.engines !== undefined && !sameObject(manifest.engines, root.engines)) {
    errors.push('package-lock.json root engines do not match package.json.');
  }

  let dependencyCount = 0;
  for (const [location, entry] of Object.entries(packages)) {
    if (!validatePackageLocation(location)) {
      errors.push('package-lock.json contains an unsafe or malformed package path: ' + location.slice(0, 160) + '.');
      continue;
    }
    if (!isRecord(entry)) {
      errors.push('package-lock.json entry ' + (location || '<root>') + ' must be an object.');
      continue;
    }
    const label = 'package-lock.json entry ' + (location || '<root>');
    if (location) {
      if (entry.link !== true) {
        if (typeof entry.version !== 'string' || !SEMVER.test(entry.version)) errors.push(label + ' must declare an exact semantic package version.');
        if (entry.name !== undefined && (typeof entry.name !== 'string' || !PACKAGE_NAME.test(entry.name))) errors.push(label + ' has an invalid package name.');
      }
      validateResolved(entry.resolved, entry, label, errors);
      if (entry.integrity !== undefined) validateIntegrity(entry.integrity, label + ' integrity', errors);
    }
    const dependencyMaps = location
      ? [['dependencies', false], ['optionalDependencies', true], ['peerDependencies', false]]
      : [['dependencies', false], ['devDependencies', false], ['optionalDependencies', true], ['peerDependencies', false]];
    for (const [field, optional] of dependencyMaps) {
      const dependencies = validateDependencyMap(entry[field], label + ' ' + field, errors);
      const peerMeta = isRecord(entry.peerDependenciesMeta) ? entry.peerDependenciesMeta : {};
      for (const dependencyName of Object.keys(dependencies)) {
        dependencyCount += 1;
        if (resolvePackage(packages, location, dependencyName)) continue;
        if (optional || field === 'peerDependencies' && peerMeta[dependencyName]?.optional === true) continue;
        errors.push(label + ' references ' + dependencyName + ' but no compatible locked package entry can be resolved.');
      }
    }
    if (entry.peerDependenciesMeta !== undefined && !isRecord(entry.peerDependenciesMeta)) {
      errors.push(label + ' peerDependenciesMeta must be an object.');
    }
  }
  return { errors, packageCount: Object.keys(packages).length - 1, dependencyCount };
}

function readBoundedJson(projectRoot, filename) {
  const file = path.join(projectRoot, filename);
  let initial;
  try { initial = lstatSync(file); } catch (cause) {
    if (cause?.code === 'ENOENT') return { missing: true };
    throw cause;
  }
  if (initial.isSymbolicLink() || !initial.isFile()) throw new Error(filename + ' must be a regular file, not a symbolic link.');
  if (initial.size < 1 || initial.size > MAX_JSON_BYTES) throw new Error(filename + ' is empty or exceeds the 16 MiB integrity-preflight limit.');
  const descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const before = fstatSync(descriptor);
    if (!before.isFile() || before.dev !== initial.dev || before.ino !== initial.ino || before.size !== initial.size || before.size > MAX_JSON_BYTES) {
      throw new Error(filename + ' changed during integrity inspection.');
    }
    const source = readFileSync(descriptor, 'utf8');
    const after = fstatSync(descriptor);
    if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error(filename + ' changed while being read.');
    }
    try {
      const value = JSON.parse(source);
      if (!isRecord(value)) throw new Error('JSON root must be an object.');
      return { value };
    } catch (cause) {
      throw new Error(filename + ' is not valid JSON (' + cause.message + ').');
    }
  } finally {
    closeSync(descriptor);
  }
}

export function inspectProjectNpmLockfile(projectRoot, manifest, { required = false } = {}) {
  const root = path.resolve(projectRoot || '');
  let fileName = null;
  let lockfile = null;
  for (const name of ['npm-shrinkwrap.json', 'package-lock.json']) {
    let result;
    try { result = readBoundedJson(root, name); } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return { ok: false, status: 'blocked', path: name, packageCount: 0, dependencyCount: 0, detail: message, errors: [message] };
    }
    if (result.missing) continue;
    fileName = name;
    lockfile = result.value;
    break;
  }
  if (!fileName) {
    const hasDependencies = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
      .some((field) => isRecord(manifest?.[field]) && Object.keys(manifest[field]).length > 0);
    const needed = required || hasDependencies;
    return {
      ok: !needed,
      status: needed ? 'blocked' : 'not-present',
      path: null,
      packageCount: 0,
      dependencyCount: 0,
      detail: needed ? 'An npm lockfile is required for this workspace but neither npm-shrinkwrap.json nor package-lock.json exists.'
        : 'No npm lockfile or declared npm dependencies require validation.',
      errors: needed ? ['An npm lockfile is required but is missing.'] : [],
    };
  }
  const result = inspectNpmLockfileIntegrity({ manifest, lockfile });
  return {
    ok: result.errors.length === 0,
    status: result.errors.length === 0 ? 'passed' : 'blocked',
    path: fileName,
    packageCount: result.packageCount,
    dependencyCount: result.dependencyCount,
    detail: result.errors.length === 0
      ? fileName + ' v3 verified: ' + result.packageCount + ' locked package(s), ' + result.dependencyCount + ' dependency edge(s).'
      : result.errors.join(' '),
    errors: result.errors,
  };
}

export function checkLockfileIntegrity(projectRoot = process.cwd()) {
  const root = path.resolve(projectRoot || '');
  let manifestResult;
  try { manifestResult = readBoundedJson(root, 'package.json'); } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, errors: [message], packageCount: 0, dependencyCount: 0 };
  }
  if (manifestResult.missing) return { ok: false, errors: ['package.json is missing.'], packageCount: 0, dependencyCount: 0 };
  const lockfile = inspectProjectNpmLockfile(root, manifestResult.value, { required: true });
  return {
    ok: lockfile.ok, status: lockfile.status, path: lockfile.path,
    packageCount: lockfile.packageCount, dependencyCount: lockfile.dependencyCount,
    detail: lockfile.detail, errors: lockfile.errors,
  };
}
