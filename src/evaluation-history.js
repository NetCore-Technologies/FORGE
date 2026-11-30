import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const DIRECTORY = '.forge/evaluations';
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_HISTORY_FILES = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/i;
const CASE_STATUSES = new Set(['passed', 'failed', 'error', 'cancelled', 'skipped']);
const MATCH_MODES = new Set(['exact', 'contains', 'starts-with']);
const VERDICTS = new Set(['passed', 'failed', 'cancelled']);

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ensureDirectory(projectRoot, { create = true } = {}) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
    throw new TypeError('projectRoot must be a non-empty path.');
  }
  const root = path.resolve(projectRoot);
  const rootInfo = lstatSync(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error('Evaluation history workspace must be a real directory.');
  }
  const state = path.join(root, '.forge');
  const history = path.join(root, DIRECTORY);
  for (const directory of [state, history]) {
    let info;
    try {
      info = lstatSync(directory);
    } catch (cause) {
      if (cause?.code !== 'ENOENT' || !create) {
        if (cause?.code === 'ENOENT') return null;
        throw cause;
      }
      mkdirSync(directory, { mode: 0o700 });
      info = lstatSync(directory);
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('Evaluation history directories must be real directories, not symlinks.');
    }
  }
  return history;
}

function datasetFingerprint(cases) {
  if (!Array.isArray(cases) || cases.length < 1 || cases.length > 50) {
    throw new TypeError('Evaluation history requires between 1 and 50 input cases.');
  }
  const normalized = cases.map((item) => {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.prompt !== 'string'
      || typeof item.expected !== 'string' || !MATCH_MODES.has(item.match)
      || typeof item.caseSensitive !== 'boolean') {
      throw new TypeError('Evaluation history input dataset is invalid.');
    }
    return {
      id: item.id,
      prompt: item.prompt,
      expected: item.expected,
      match: item.match,
      caseSensitive: item.caseSensitive,
    };
  });
  return sha256(JSON.stringify(normalized));
}

function summarizeEvaluation(evaluation, cases) {
  if (!isRecord(evaluation) || evaluation.schemaVersion !== 1
    || typeof evaluation.evaluationId !== 'string' || !UUID.test(evaluation.evaluationId)
    || typeof evaluation.model !== 'string' || !evaluation.model.trim() || evaluation.model.length > 256
    || evaluation.provider !== 'ollama' || evaluation.localOnly !== true
    || !Number.isSafeInteger(evaluation.minimumScore) || evaluation.minimumScore < 0 || evaluation.minimumScore > 100
    || !Number.isSafeInteger(evaluation.score) || evaluation.score < 0 || evaluation.score > 100
    || !VERDICTS.has(evaluation.verdict) || typeof evaluation.qualityGate !== 'boolean'
    || !Number.isSafeInteger(evaluation.durationMs) || evaluation.durationMs < 0
    || typeof evaluation.completedAt !== 'string' || Number.isNaN(Date.parse(evaluation.completedAt))
    || !isRecord(evaluation.counts) || !isRecord(evaluation.latency)
    || !Array.isArray(evaluation.cases) || evaluation.cases.length < 1 || evaluation.cases.length > 50
    || evaluation.cases.length !== cases.length) {
    throw new TypeError('Evaluation result cannot be stored because its metadata is invalid.');
  }
  const counts = {};
  for (const key of ['total', 'passed', 'failed', 'errors', 'cancelled', 'skipped']) {
    const value = evaluation.counts[key];
    if (!Number.isSafeInteger(value) || value < 0 || value > 50) {
      throw new TypeError('Evaluation result contains invalid case counts.');
    }
    counts[key] = value;
  }
  if (counts.total !== evaluation.cases.length
    || counts.passed + counts.failed + counts.errors + counts.cancelled + counts.skipped !== counts.total) {
    throw new TypeError('Evaluation result case counts are inconsistent.');
  }
  const latency = {};
  for (const key of ['averageMs', 'p50Ms', 'p95Ms']) {
    const value = evaluation.latency[key];
    if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
      throw new TypeError('Evaluation result contains invalid latency metrics.');
    }
    latency[key] = value;
  }
  const caseSummaries = evaluation.cases.map((item, index) => {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id !== cases[index].id
      || !CASE_STATUSES.has(item.status) || typeof item.passed !== 'boolean'
      || !MATCH_MODES.has(item.match)
      || !Number.isSafeInteger(item.durationMs) || item.durationMs < 0) {
      throw new TypeError('Evaluation result contains an invalid case summary.');
    }
    return {
      id: item.id,
      status: item.status,
      passed: item.passed,
      match: item.match,
      durationMs: item.durationMs,
    };
  });
  if (caseSummaries.filter((item) => item.status === 'passed').length !== counts.passed
    || caseSummaries.filter((item) => item.status === 'failed').length !== counts.failed
    || caseSummaries.filter((item) => item.status === 'error').length !== counts.errors
    || caseSummaries.filter((item) => item.status === 'cancelled').length !== counts.cancelled
    || caseSummaries.filter((item) => item.status === 'skipped').length !== counts.skipped) {
    throw new TypeError('Evaluation result case statuses do not match its aggregate counts.');
  }
  return {
    schemaVersion: 1,
    evaluationId: evaluation.evaluationId,
    provider: 'ollama',
    model: evaluation.model,
    localOnly: true,
    minimumScore: evaluation.minimumScore,
    score: evaluation.score,
    verdict: evaluation.verdict,
    qualityGate: evaluation.qualityGate,
    counts,
    latency,
    durationMs: evaluation.durationMs,
    completedAt: new Date(evaluation.completedAt).toISOString(),
    dataset: {
      sha256: datasetFingerprint(cases),
      caseCount: cases.length,
    },
    cases: caseSummaries,
  };
}

function readRecord(directory, filename) {
  const file = path.join(directory, filename);
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size < 1 || info.size > MAX_RECORD_BYTES) return null;
    const record = JSON.parse(readFileSync(descriptor, 'utf8'));
    if (!isRecord(record) || record.schemaVersion !== 1 || !UUID.test(record.evaluationId || '')
      || filename !== record.evaluationId + '.json'
      || typeof record.recordHash !== 'string' || !HASH.test(record.recordHash)) return null;
    const { recordHash, ...body } = record;
    if (sha256(JSON.stringify(body)) !== recordHash) return null;
    return record;
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function persistEvaluationSummary(projectRoot, evaluation, cases) {
  const directory = ensureDirectory(projectRoot);
  const body = summarizeEvaluation(evaluation, cases);
  const record = { ...body, recordHash: sha256(JSON.stringify(body)) };
  const content = JSON.stringify(record, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > MAX_RECORD_BYTES) {
    throw new RangeError('Evaluation history record exceeds the 64 KiB limit.');
  }
  const temporary = path.join(directory, '.' + record.evaluationId + '.' + randomUUID() + '.tmp');
  const target = path.join(directory, record.evaluationId + '.json');
  try {
    writeFileSync(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    const info = lstatSync(temporary);
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_RECORD_BYTES) {
      throw new Error('Temporary evaluation history file is not a safe regular file.');
    }
    renameSync(temporary, target);
    const saved = lstatSync(target);
    if (saved.isSymbolicLink() || !saved.isFile()) {
      throw new Error('Saved evaluation history file is not a safe regular file.');
    }
  } finally {
    rmSync(temporary, { force: true });
  }
  return { saved: true, evaluationId: record.evaluationId, recordHash: record.recordHash };
}

export function listEvaluationHistory(projectRoot, limit = 20) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError('Evaluation history limit must be between 1 and 100.');
  }
  const directory = ensureDirectory(projectRoot, { create: false });
  if (!directory) return [];
  const names = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && UUID.test(entry.name.replace(/\.json$/i, '')) && /\.json$/i.test(entry.name))
    .map((entry) => entry.name)
    .slice(0, MAX_HISTORY_FILES);
  return names.map((name) => readRecord(directory, name))
    .filter(Boolean)
    .sort((left, right) => right.completedAt.localeCompare(left.completedAt))
    .slice(0, limit);
}
