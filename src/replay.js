import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const MAX_CACHE_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 10000;

function safeFlags(flags) {
  return flags | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
}

function readCache(file) {
  let descriptor;
  try {
    descriptor = openSync(file, safeFlags(constants.O_RDONLY));
  } catch (cause) {
    if (cause && cause.code === 'ENOENT') return { version: 1, entries: [] };
    if (cause && cause.code === 'ELOOP') throw new Error('webhook replay cache must not be a symbolic link');
    throw cause;
  }
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile()) throw new Error('webhook replay cache must be a regular file');
    if (info.size > MAX_CACHE_BYTES) throw new Error('webhook replay cache exceeds the 2 MiB safety limit');
    const parsed = JSON.parse(readFileSync(descriptor, 'utf8'));
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
      throw new Error('webhook replay cache has an unsupported schema');
    }
    if (parsed.entries.length > MAX_ENTRIES || parsed.entries.some((entry) => (
      !entry || typeof entry.digest !== 'string' || !/^[a-f0-9]{64}$/.test(entry.digest)
      || !Number.isSafeInteger(entry.expiresAt)
    ))) {
      throw new Error('webhook replay cache contains invalid entries');
    }
    return parsed;
  } finally {
    closeSync(descriptor);
  }
}

export function reserveWebhookDelivery(projectRoot, replayKey, expiresAt, now = Date.now()) {
  if (typeof replayKey !== 'string' || !replayKey || !Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(now)) {
    throw new Error('webhook replay reservation requires a key and integer expiry');
  }
  const directory = path.join(projectRoot, '.forge');
  const cacheFile = path.join(directory, 'webhook-replays.json');
  const lockFile = path.join(directory, '.webhook-replays.lock');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let lockDescriptor;
  try {
    lockDescriptor = openSync(lockFile, safeFlags(constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL), 0o600);
  } catch (cause) {
    if (cause && cause.code === 'EEXIST') {
      throw new Error('another FORGE process is validating a webhook delivery; retry this request');
    }
    if (cause && cause.code === 'ELOOP') throw new Error('webhook replay lock must not be a symbolic link');
    throw cause;
  }
  try {
    const cache = readCache(cacheFile);
    const activeEntries = cache.entries.filter((entry) => entry.expiresAt > now);
    const digest = createHash('sha256').update(replayKey).digest('hex');
    if (activeEntries.some((entry) => entry.digest === digest)) {
      return { accepted: false, reason: 'replay' };
    }
    if (activeEntries.length >= MAX_ENTRIES) {
      throw new Error('webhook replay cache is full; wait for entries to expire or remove local replay state deliberately');
    }
    const updated = {
      version: 1,
      entries: [...activeEntries, { digest, expiresAt }],
    };
    const temporary = `${cacheFile}.${process.pid}.${randomUUID()}.tmp`;
    let descriptor;
    try {
      descriptor = openSync(temporary, safeFlags(constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL), 0o600);
      writeFileSync(descriptor, `${JSON.stringify(updated, null, 2)}\n`);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporary, cacheFile);
    } catch (cause) {
      if (descriptor !== undefined) closeSync(descriptor);
      try { unlinkSync(temporary); } catch { /* Preserve the cache write failure. */ }
      throw cause;
    }
    return { accepted: true, reason: 'first-delivery' };
  } finally {
    closeSync(lockDescriptor);
    try { unlinkSync(lockFile); } catch { /* Lock cleanup must not hide the replay decision. */ }
  }
}
