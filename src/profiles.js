import {
  constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const STORE = path.join('.forge', 'profiles.json');
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const CHECK = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;
const BASE_PROFILES = new Set(['quick', 'standard', 'release']);
const MAX_PROFILES = 50;
const MAX_BYTES = 128 * 1024;

function validateName(value) {
  if (typeof value !== 'string' || !NAME.test(value)) {
    throw new TypeError('Profile name must start with a letter or number and contain at most 48 letters, numbers, dots, underscores or hyphens.');
  }
  return value;
}

function ensureStateDirectory(projectRoot) {
  const root = path.resolve(projectRoot);
  const directory = path.join(root, '.forge');
  try {
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('.forge must be a real directory, not a symbolic link.');
  } catch (cause) {
    if (cause?.code !== 'ENOENT') throw cause;
    mkdirSync(directory, { mode: 0o700 });
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('.forge changed while creating profile storage.');
  }
  return { directory, file: path.join(root, STORE) };
}

function readStore(projectRoot) {
  const { file } = ensureStateDirectory(projectRoot);
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  } catch (cause) {
    if (cause?.code === 'ENOENT') return { version: 1, profiles: [] };
    throw cause;
  }
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > MAX_BYTES) throw new Error('Execution profile storage is not a regular file or exceeds 128 KiB.');
    const store = JSON.parse(readFileSync(descriptor, 'utf8'));
    if (!store || store.version !== 1 || !Array.isArray(store.profiles) || store.profiles.length > MAX_PROFILES) {
      throw new Error('Execution profile storage has an unsupported or invalid schema.');
    }
    const names = new Set();
    for (const profile of store.profiles) {
      if (profile.concurrency === undefined) profile.concurrency = 1;
      validateProfileShape(profile);
      if (names.has(profile.name)) throw new Error('Execution profile storage contains duplicate names.');
      names.add(profile.name);
    }
    return store;
  } finally {
    closeSync(descriptor);
  }
}

function validateProfileShape(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new TypeError('Profile must be an object.');
  validateName(profile.name);
  if (typeof profile.description !== 'string' || profile.description.length > 240) {
    throw new TypeError('Profile description must be at most 240 characters.');
  }
  if (!BASE_PROFILES.has(profile.profile)) throw new TypeError('Base profile must be quick, standard or release.');
  if (!Number.isSafeInteger(profile.timeoutSeconds) || profile.timeoutSeconds < 1 || profile.timeoutSeconds > 1800) {
    throw new RangeError('Profile timeoutSeconds must be between 1 and 1800.');
  }
  if (!Number.isSafeInteger(profile.retries) || profile.retries < 0 || profile.retries > 3) {
    throw new RangeError('Profile retries must be between 0 and 3.');
  }
  if (!Number.isSafeInteger(profile.concurrency) || profile.concurrency < 1 || profile.concurrency > 8) {
    throw new RangeError('Profile concurrency must be between 1 and 8.');
  }
  if (!Array.isArray(profile.only) || profile.only.length < 1 || profile.only.length > 100) {
    throw new TypeError('A profile must select between 1 and 100 checks.');
  }
  const seen = new Set();
  for (const check of profile.only) {
    if (typeof check !== 'string' || !CHECK.test(check) || seen.has(check)) {
      throw new TypeError('Profile check names must be valid and unique.');
    }
    seen.add(check);
  }
  if (typeof profile.createdAt !== 'string' || Number.isNaN(Date.parse(profile.createdAt))
    || typeof profile.updatedAt !== 'string' || Number.isNaN(Date.parse(profile.updatedAt))) {
    throw new TypeError('Profile timestamps are invalid.');
  }
}

function writeStore(projectRoot, store) {
  const { directory, file } = ensureStateDirectory(projectRoot);
  const payload = JSON.stringify(store, null, 2) + '\n';
  if (Buffer.byteLength(payload, 'utf8') > MAX_BYTES) throw new RangeError('Execution profile storage exceeds 128 KiB.');
  try {
    const existing = lstatSync(file);
    if (existing.isSymbolicLink() || !existing.isFile()) throw new Error('Execution profile storage must be a regular file.');
  } catch (cause) {
    if (cause?.code !== 'ENOENT') throw cause;
  }
  const temporary = path.join(directory, 'profiles.' + process.pid + '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* no temporary file to clean up */ }
    throw cause;
  }
}

export function listExecutionProfiles(projectRoot) {
  const store = readStore(projectRoot);
  return store.profiles.map((profile) => ({ ...profile, only: [...profile.only] }));
}

export function getExecutionProfile(projectRoot, name) {
  validateName(name);
  const profile = readStore(projectRoot).profiles.find((item) => item.name === name);
  if (!profile) throw new Error('Execution profile not found: ' + name);
  return { ...profile, only: [...profile.only] };
}

export function saveExecutionProfile(projectRoot, input, { availableChecks } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Profile input must be an object.');
  const allowed = new Set(['name', 'description', 'profile', 'timeoutSeconds', 'retries', 'concurrency', 'only']);
  const unexpected = Object.keys(input).filter((key) => !allowed.has(key));
  if (unexpected.length) throw new TypeError('Unsupported profile field(s): ' + unexpected.join(', '));
  const name = validateName(input.name);
  const profile = input.profile === undefined ? 'standard' : input.profile;
  const timeoutSeconds = input.timeoutSeconds === undefined ? 120 : input.timeoutSeconds;
  const retries = input.retries === undefined ? 0 : input.retries;
  const concurrency = input.concurrency === undefined ? 1 : input.concurrency;
  const description = input.description === undefined ? '' : input.description;
  if (typeof description !== 'string' || description.length > 240) throw new TypeError('Description must be at most 240 characters.');
  if (!BASE_PROFILES.has(profile)) throw new TypeError('Base profile must be quick, standard or release.');
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 1800) {
    throw new RangeError('Timeout must be between 1 and 1800 seconds.');
  }
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 3) throw new RangeError('Retries must be between 0 and 3.');
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new RangeError('Concurrency must be between 1 and 8.');
  if (!Array.isArray(input.only) || input.only.length < 1 || input.only.length > 100) {
    throw new TypeError('Select between 1 and 100 discovered checks.');
  }
  const only = input.only.map((item) => {
    if (typeof item !== 'string' || !CHECK.test(item)) throw new TypeError('Selected check names are invalid.');
    return item;
  });
  if (new Set(only).size !== only.length) throw new TypeError('Selected check names must be unique.');
  if (availableChecks !== undefined) {
    if (!Array.isArray(availableChecks)) throw new TypeError('availableChecks must be an array.');
    const available = new Set(availableChecks);
    const unknown = only.filter((item) => !available.has(item));
    if (unknown.length) throw new Error('Checks are no longer available in the selected project profile: ' + unknown.join(', '));
  }

  const store = readStore(projectRoot);
  const existing = store.profiles.find((item) => item.name === name);
  if (!existing && store.profiles.length >= MAX_PROFILES) throw new RangeError('A workspace can store at most 50 execution profiles.');
  const now = new Date().toISOString();
  const saved = {
    name,
    description: description.trim(),
    profile,
    timeoutSeconds,
    retries,
    concurrency,
    only,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  validateProfileShape(saved);
  store.profiles = existing
    ? store.profiles.map((item) => item.name === name ? saved : item)
    : [...store.profiles, saved];
  store.profiles.sort((left, right) => left.name.localeCompare(right.name));
  writeStore(projectRoot, store);
  return { ...saved, only: [...saved.only] };
}

export function deleteExecutionProfile(projectRoot, name) {
  validateName(name);
  const store = readStore(projectRoot);
  const index = store.profiles.findIndex((profile) => profile.name === name);
  if (index < 0) throw new Error('Execution profile not found: ' + name);
  store.profiles.splice(index, 1);
  writeStore(projectRoot, store);
  return { deleted: true, name };
}
