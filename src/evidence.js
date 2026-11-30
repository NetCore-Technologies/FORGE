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
import { randomUUID } from 'node:crypto';

export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
export const MAX_EVIDENCE_RECORDS = 50000;
const EVENT_RELATIVE_PATH = path.join('.forge', 'events.jsonl');
const LOCK_RELATIVE_PATH = path.join('.forge', '.events.lock');

function eventPaths(projectRoot) {
  return {
    directory: path.join(projectRoot, '.forge'),
    file: path.join(projectRoot, EVENT_RELATIVE_PATH),
    lock: path.join(projectRoot, LOCK_RELATIVE_PATH),
  };
}

function noFollowFlags(base) {
  return base | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
}

function readRaw(projectRoot) {
  const { file } = eventPaths(projectRoot);
  let descriptor;
  try {
    descriptor = openSync(file, noFollowFlags(constants.O_RDONLY));
  } catch (cause) {
    if (cause && cause.code === 'ENOENT') return '';
    if (cause && cause.code === 'ELOOP') throw new Error('execution evidence must not be a symbolic link');
    throw cause;
  }
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile()) throw new Error('execution evidence must be a regular file');
    if (info.size > MAX_EVIDENCE_BYTES) {
      throw new Error(`execution evidence exceeds the ${MAX_EVIDENCE_BYTES} byte safety limit; archive it outside FORGE before continuing`);
    }
    return readFileSync(descriptor, 'utf8');
  } finally {
    closeSync(descriptor);
  }
}

function parseLines(raw) {
  return raw.split(/\r?\n/).filter(Boolean).map((line, index) => {
    try {
      const event = JSON.parse(line);
      if (!event || typeof event !== 'object' || Array.isArray(event)
        || typeof event.id !== 'string' || typeof event.type !== 'string') {
        throw new Error('event must be an object with string id and type fields');
      }
      return event;
    } catch (cause) {
      throw new Error(`execution evidence contains invalid JSON or an invalid event on line ${index + 1}: ${cause.message}`);
    }
  });
}

function acquireLock(lockFile) {
  try {
    return openSync(lockFile, noFollowFlags(constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL), 0o600);
  } catch (cause) {
    if (cause && cause.code === 'EEXIST') {
      throw new Error('another FORGE process is updating execution evidence; retry this command');
    }
    if (cause && cause.code === 'ELOOP') throw new Error('execution evidence lock must not be a symbolic link');
    throw cause;
  }
}

function pruneUnlocked(file, events, keep) {
  const retained = events.slice(-keep);
  const removed = events.length - retained.length;
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  let descriptor;
  try {
    descriptor = openSync(temporary, noFollowFlags(constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL), 0o600);
    if (retained.length) writeFileSync(descriptor, retained.map((event) => JSON.stringify(event)).join('\n') + '\n');
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, file);
  } catch (cause) {
    if (descriptor !== undefined) closeSync(descriptor);
    try { unlinkSync(temporary); } catch { /* Preserve the original file-system error. */ }
    throw cause;
  }
  return { removed, retained: retained.length };
}

export function readEvidence(projectRoot) {
  return parseLines(readRaw(projectRoot));
}

export function appendEvidence(projectRoot, event, { maxRecords = 5000 } = {}) {
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_EVIDENCE_RECORDS) {
    throw new Error(`maxRecords must be an integer between 1 and ${MAX_EVIDENCE_RECORDS}`);
  }
  if (!event || typeof event !== 'object' || typeof event.id !== 'string' || typeof event.type !== 'string') {
    throw new Error('evidence event must contain string id and type fields');
  }
  const { directory, file, lock } = eventPaths(projectRoot);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lockDescriptor = acquireLock(lock);
  let descriptor;
  try {
    const raw = readRaw(projectRoot);
    const previous = parseLines(raw);
    const line = `${JSON.stringify(event)}\n`;
    if (Buffer.byteLength(raw) + Buffer.byteLength(line) > MAX_EVIDENCE_BYTES) {
      const compacted = pruneUnlocked(file, previous, Math.min(maxRecords, Math.max(1, Math.floor(maxRecords / 2))));
      if (compacted.retained >= maxRecords) {
        throw new Error('execution evidence is full; use forge trace prune --keep N');
      }
    }
    descriptor = openSync(file, noFollowFlags(constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT), 0o600);
    const info = fstatSync(descriptor);
    if (!info.isFile()) throw new Error('execution evidence must be a regular file');
    if (info.size + Buffer.byteLength(line) > MAX_EVIDENCE_BYTES) {
      throw new Error('execution evidence is full; use forge trace prune --keep N');
    }
    writeFileSync(descriptor, line);
    closeSync(descriptor);
    descriptor = undefined;
    const next = [...previous, event];
    if (next.length > maxRecords) pruneUnlocked(file, next, maxRecords);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    closeSync(lockDescriptor);
    try { unlinkSync(lock); } catch { /* Lock cleanup must not mask the operation result. */ }
  }
}

export function pruneEvidence(projectRoot, keep = 5000) {
  if (!Number.isSafeInteger(keep) || keep < 1 || keep > MAX_EVIDENCE_RECORDS) {
    throw new Error(`--keep must be an integer between 1 and ${MAX_EVIDENCE_RECORDS}`);
  }
  const { directory, file, lock } = eventPaths(projectRoot);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lockDescriptor = acquireLock(lock);
  try {
    const events = readEvidence(projectRoot);
    const result = pruneUnlocked(file, events, keep);
    return { ...result, total: events.length, file: EVENT_RELATIVE_PATH };
  } finally {
    closeSync(lockDescriptor);
    try { unlinkSync(lock); } catch { /* Lock cleanup must not mask the operation result. */ }
  }
}
