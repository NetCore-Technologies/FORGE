import {
  constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, statSync, writeSync,
} from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { resolveTrustedSystemTool } from '../system-tools.js';
import { createVerificationPlan } from '../verify.js';
import { discoverVerificationHooks } from '../hooks.js';
import { validateApprovalReceipt } from '../approval.js';
import { runVerificationLifecycleAsync } from '../lifecycle.js';
import { sanitizeDiagnosticText } from '../trace-analysis.js';
import { appendEvidence } from '../evidence.js';
import { getProjectResourceBudget } from '../resource-budget.js';
import { applyVerificationManifest } from './manifest.js';
import { selectVerificationSteps } from '../verification-manifest.js';
import { createEnvironmentSnapshot } from '../environment-snapshot.js';
import { inspectProjectNpmLockfile } from '../lockfile-integrity.js';
import { createVerificationEnvironment } from '../execution-environment.js';

const TRACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_TRACE_BYTES = 5 * 1024 * 1024;
const MAX_TRACE_EVENTS = 10000;

function assertProjectRoot(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
    throw new TypeError('projectRoot must be a non-empty path');
  }
  return path.resolve(projectRoot);
}

function ensureRealDirectory(directory) {
  try {
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('trace storage path must be a real directory');
    }
  } catch (cause) {
    if (!cause || cause.code !== 'ENOENT') throw cause;
    mkdirSync(directory, { mode: 0o700 });
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('trace storage path changed during creation');
    }
  }
}

function traceDirectory(projectRoot) {
  const root = assertProjectRoot(projectRoot);
  const state = path.join(root, '.forge');
  ensureRealDirectory(state);
  const directory = path.join(state, 'traces');
  ensureRealDirectory(directory);
  return directory;
}

function appendTraceEvent(projectRoot, traceId, sequence, type, data = {}) {
  if (!TRACE_ID.test(traceId)) throw new TypeError('traceId is invalid');
  const directory = traceDirectory(projectRoot);
  const file = path.join(directory, traceId + '.jsonl');
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW || 0);
  const descriptor = openSync(file, flags, 0o600);
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > MAX_TRACE_BYTES) {
      throw new Error('trace file is not a regular file or exceeds the 5 MiB limit');
    }
    const line = Buffer.from(JSON.stringify({
      traceId,
      sequence,
      timestamp: new Date().toISOString(),
      type,
      data,
    }) + '\n', 'utf8');
    let offset = 0;
    while (offset < line.length) offset += writeSync(descriptor, line, offset, line.length - offset);
  } finally {
    closeSync(descriptor);
  }
}

function safeEventData(event, captureOutput = false) {
  const data = {};
  for (const key of ['name', 'status', 'reason', 'durationMs', 'attempt', 'attempts',
    'retryCount', 'exitCode', 'errorCode', 'signal']) {
    if (event[key] !== undefined && (typeof event[key] === 'string'
      || typeof event[key] === 'number' || typeof event[key] === 'boolean' || event[key] === null)) {
      data[key] = event[key];
    }
  }
  if (event.type === 'verification.approval.granted') {
    if (event.approved === true) data.approved = true;
    if (typeof event.actor === 'string' && event.actor.length <= 80) data.actor = event.actor;
    if (['control-center', 'cli-flag', 'python-sdk'].includes(event.method)) data.method = event.method;
    if (['verification-run', 'saved-profile', 'engine-run'].includes(event.scope)) data.scope = event.scope;
    if (typeof event.approvedAt === 'string' && !Number.isNaN(Date.parse(event.approvedAt))) {
      data.approvedAt = event.approvedAt;
    }
    if (typeof event.note === 'string' && event.note.length <= 240) data.note = event.note;
  }
  if (captureOutput && typeof event.output === 'string') {
    const diagnostic = sanitizeDiagnosticText(event.output);
    if (diagnostic) data.diagnostic = diagnostic;
  }
  return data;
}

export function evaluateExecution(results) {
  if (!Array.isArray(results)) throw new TypeError('execution results must be an array');
  const counts = {
    total: results.length,
    passed: results.filter((item) => item.status === 'passed').length,
    failed: results.filter((item) => item.status === 'failed').length,
    errors: results.filter((item) => item.status === 'error').length,
    cancelled: results.filter((item) => item.status === 'cancelled').length,
    skipped: results.filter((item) => item.status === 'skipped').length,
  };
  const completed = counts.passed + counts.failed + counts.errors;
  const score = counts.total === 0 ? 0 : Math.round((counts.passed / counts.total) * 100);
  const verdict = counts.cancelled > 0 ? 'cancelled'
    : counts.failed > 0 || counts.errors > 0 || counts.skipped > 0 || counts.passed !== counts.total
      ? 'failed' : 'passed';
  return {
    version: 1,
    verdict,
    score,
    counts,
    completed,
    qualityGate: verdict === 'passed' && counts.total > 0,
    evaluatedAt: new Date().toISOString(),
  };
}

export function inferExecutionPlan(projectRoot, {
  profile = 'standard',
  only = null,
  timeoutSeconds = 120,
  retries = 0,
  concurrency = 1,
  env = process.env,
} = {}) {
  const root = assertProjectRoot(projectRoot);
  const resourceBudget = getProjectResourceBudget(root);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new RangeError('concurrency must be between 1 and 8');
  }
  if (concurrency > resourceBudget.maxConcurrency) {
    throw new RangeError('concurrency exceeds this project\'s resource budget of ' + resourceBudget.maxConcurrency + ' workers.');
  }
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 1800) {
    throw new RangeError('timeoutSeconds must be between 1 and 1800');
  }
  if (timeoutSeconds > resourceBudget.maxCheckTimeoutSeconds) {
    throw new RangeError('timeoutSeconds exceeds this project\'s resource budget of ' + resourceBudget.maxCheckTimeoutSeconds + ' seconds.');
  }
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 5) {
    throw new RangeError('retries must be between 0 and 5');
  }
  const detected = createVerificationPlan(root, { profile });
  const manifest = applyVerificationManifest(root, detected.steps);
  const hooks = discoverVerificationHooks(root, { timeoutSeconds });
  let steps = manifest.steps;
  if (only !== null && only !== undefined && only !== '') {
    const names = Array.isArray(only) ? only : String(only).split(',');
    const selected = names.map((name) => String(name).trim());
    if (selected.some((name) => !name)) throw new Error('selected check names must not be empty');
    if (new Set(selected).size !== selected.length) throw new Error('selected check names must not contain duplicates');
    steps = selectVerificationSteps(steps, selected);
  }
  if (steps.length + hooks.total > resourceBudget.maxChecksPerRun) {
    throw new RangeError('selected checks and hooks exceed this project\'s resource budget of ' + resourceBudget.maxChecksPerRun + ' total steps.');
  }
  steps = steps.map((step) => ({
    ...step,
    timeoutMs: timeoutSeconds * 1000,
    retryBudget: retries,
  }));
  const executionEnvironment = createVerificationEnvironment(root, env);
  const environmentSnapshot = createEnvironmentSnapshot({ env: executionEnvironment });
  return {
    schemaVersion: 1,
    engine: 'FORGE Execution Engine',
    environmentSnapshot,
    mode: 'local',
    inference: 'manifest-and-toolchain',
    manifest: { applied: manifest.applied, path: manifest.path, checkCount: steps.length },
    profile,
    timeoutSeconds,
    retries,
    concurrency,
    resourceBudget,
    approvalRequired: hooks.requireApproval === true,
    totalHooks: hooks.total,
    hooks: {
      preVerification: hooks.preVerification.map(({ name, scriptName, command, args }) => ({ name, scriptName, command, args })),
      postVerification: hooks.postVerification.map(({ name, scriptName, command, args }) => ({ name, scriptName, command, args })),
    },
    stages: [
      { id: 'discover', label: 'Discover project inputs', mode: 'read-only' },
      { id: 'infer', label: 'Infer verification workflow', mode: 'deterministic' },
      { id: 'pre-hooks', label: 'Run declared pre-verification hooks', mode: 'package-scripts' },
      { id: 'execute', label: 'Execute approved project checks', mode: 'local-processes' },
      { id: 'post-hooks', label: 'Run declared post-verification hooks', mode: 'package-scripts' },
      { id: 'evaluate', label: 'Evaluate quality gates', mode: 'deterministic' },
      { id: 'trace', label: 'Persist execution trace and evidence', mode: 'local-storage' },
      { id: 'deploy', label: 'Evaluate deployment readiness', mode: 'preflight-only' },
    ],
    total: steps.length,
    checks: steps.map((step) => ({
      name: step.name,
      adapter: step.adapter,
      command: step.command,
      args: step.args,
      timeoutMs: step.timeoutMs,
      retryBudget: step.retryBudget,
      enabled: step.enabled !== false,
      ...(step.skipReason ? { skipReason: step.skipReason } : {}),
      ...(step.condition ? { condition: step.condition } : {}),
      ...(step.runWhen ? { runWhen: { ...step.runWhen } } : {}),
      ...(Array.isArray(step.dependsOn) && step.dependsOn.length
        ? { dependsOn: [...step.dependsOn] } : {}),
    })),
  };
}

export function createEnginePlan(projectRoot, options = {}) {
  return inferExecutionPlan(projectRoot, options);
}

export async function runExecutionEngine({
  projectRoot,
  profile = 'standard',
  timeoutSeconds = 120,
  timeoutMs,
  retries = 0,
  concurrency = 1,
  only = null,
  steps: suppliedSteps,
  signal,
  onEvent,
  traceId = randomUUID(),
  source = 'cli',
  captureOutput = false,
  maxOutputBytes,
  runHooks = true,
  approval,
  env = process.env,
} = {}) {
  const root = assertProjectRoot(projectRoot);
  if (!TRACE_ID.test(traceId)) throw new TypeError('traceId must be a UUID');
  if (typeof captureOutput !== 'boolean') throw new TypeError('captureOutput must be a boolean');
  if (typeof runHooks !== 'boolean') throw new TypeError('runHooks must be a boolean');
  let approvalReceipt = null;
  if (onEvent !== undefined && typeof onEvent !== 'function') throw new TypeError('onEvent must be a function');
  if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function')) {
    throw new TypeError('signal must be an AbortSignal');
  }
  if (typeof source !== 'string' || !/^[a-z0-9-]{1,32}$/.test(source)) {
    throw new TypeError('source must be a short lowercase identifier');
  }
  const plannedTimeout = timeoutMs === undefined ? timeoutSeconds : Math.ceil(timeoutMs / 1000);
  const resourceBudget = getProjectResourceBudget(root);
  const plan = suppliedSteps
    ? null
    : inferExecutionPlan(root, { profile, only, timeoutSeconds: plannedTimeout, retries, concurrency, env });
  const hooks = runHooks
    ? discoverVerificationHooks(root, { timeoutSeconds: plannedTimeout })
    : { preVerification: [], postVerification: [], total: 0, requireApproval: false };
  approvalReceipt = approval === undefined || approval === null
    ? null : validateApprovalReceipt(approval, { scope: 'verification-run' });
  if (hooks.requireApproval && !approvalReceipt) {
    throw new Error('This workspace requires an explicit manual approval before verification can start.');
  }
  const executionEnvironment = createVerificationEnvironment(root, env);
  const environmentSnapshot = plan?.environmentSnapshot
    || createEnvironmentSnapshot({ env: executionEnvironment });
  const steps = suppliedSteps || plan.checks.map((item) => ({
    ...item,
    timeoutMs: item.timeoutMs,
    retryBudget: item.retryBudget,
  }));
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new RangeError('concurrency must be between 1 and 8');
  }
  if (concurrency > resourceBudget.maxConcurrency) {
    throw new RangeError('concurrency exceeds this project\'s resource budget of ' + resourceBudget.maxConcurrency + ' workers.');
  }
  if ((!suppliedSteps || timeoutMs !== undefined)
    && (!Number.isSafeInteger(plannedTimeout) || plannedTimeout < 1
      || plannedTimeout > resourceBudget.maxCheckTimeoutSeconds)) {
    throw new RangeError('timeout exceeds this project\'s resource budget of ' + resourceBudget.maxCheckTimeoutSeconds + ' seconds.');
  }
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 500) {
    throw new TypeError('execution requires between 1 and 500 planned steps');
  }
  if (steps.length + hooks.total > resourceBudget.maxChecksPerRun) {
    throw new RangeError('planned checks and hooks exceed this project\'s resource budget of ' + resourceBudget.maxChecksPerRun + ' checks per run.');
  }
  const outputLimit = maxOutputBytes === undefined ? Math.min(2 * 1024 * 1024, resourceBudget.maxOutputBytes) : maxOutputBytes;
  if (!Number.isSafeInteger(outputLimit) || outputLimit < 1024 || outputLimit > resourceBudget.maxOutputBytes) {
    throw new RangeError('maxOutputBytes must be between 1024 and this project\'s resource budget (' + resourceBudget.maxOutputBytes + ').');
  }
  for (const step of steps) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
      throw new TypeError('each execution step must be an object');
    }
    if (step.timeoutMs !== undefined
      && (!Number.isSafeInteger(step.timeoutMs) || step.timeoutMs < 1
        || step.timeoutMs > resourceBudget.maxCheckTimeoutSeconds * 1000)) {
      throw new RangeError('a check timeout must be a positive integer within this project\'s resource budget of ' + resourceBudget.maxCheckTimeoutSeconds + ' seconds.');
    }
  }
  const longestStepTimeout = Math.max(...steps.map((step) => step.timeoutMs === undefined
    ? plannedTimeout * 1000 : step.timeoutMs));
  if (longestStepTimeout > resourceBudget.maxCheckTimeoutSeconds * 1000) {
    throw new RangeError('a check timeout exceeds this project\'s resource budget of ' + resourceBudget.maxCheckTimeoutSeconds + ' seconds.');
  }
  const startedAt = new Date().toISOString();
  let sequence = 0;
  let traceWarning = null;
  let evidenceWarning = null;
  let results = [];
  let error = null;
  let status;
  let evaluation;
  const emit = (type, data = {}) => {
    sequence += 1;
    try {
      appendTraceEvent(root, traceId, sequence, type, data);
    } catch (cause) {
      traceWarning = traceWarning || (cause instanceof Error ? cause.message : String(cause));
    }
  };
  emit('engine.run.started', { profile, source, checkCount: steps.length, concurrency, resourceBudget, maxOutputBytes: outputLimit, environmentFingerprint: environmentSnapshot.fingerprint, startedAt });
  emit('engine.environment.snapshot', environmentSnapshot);
  emit('engine.stage.completed', { stage: 'discover', outcome: 'ready' });
  emit('engine.stage.completed', { stage: 'infer', outcome: 'ready', checkCount: steps.length, hookCount: hooks.total });
  if (approvalReceipt) emit('engine.approval.granted', approvalReceipt);
  try {
    results = await runVerificationLifecycleAsync(steps, root, {
      hooks,
      maxChecksPerRun: resourceBudget.maxChecksPerRun,
      timeoutSeconds: plannedTimeout,
      approval: approvalReceipt,
      capture: captureOutput,
      env: executionEnvironment,
      timeoutMs: Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : undefined,
      retries,
      concurrency,
      maxOutputBytes: outputLimit,
      signal,
      correlationId: traceId,
      onEvent: (event) => {
        emit(event.type, safeEventData(event, captureOutput));
        if (event.type === 'verification.hooks.phase.completed') {
          emit('engine.stage.completed', {
            stage: event.phase === 'preVerification' ? 'pre-hooks' : 'post-hooks',
            outcome: event.outcome,
            hookCount: event.count,
          });
        }
        if (onEvent) onEvent(event);
      },
    });
    status = results.some((item) => item.status === 'cancelled') ? 'cancelled'
      : results.some((item) => item.status === 'failed' || item.status === 'error' || item.status === 'skipped') ? 'failed' : 'passed';
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
    status = signal?.aborted ? 'cancelled' : 'error';
    emit('engine.execution.error', { errorCode: cause && typeof cause.code === 'string' ? cause.code : 'ENGINE_ERROR' });
  }
  const completedAt = new Date().toISOString();
  evaluation = evaluateExecution(results);
  if (status === 'error') evaluation = { ...evaluation, verdict: 'error', qualityGate: false };
  else if (status === 'cancelled') evaluation = { ...evaluation, verdict: 'cancelled', qualityGate: false };
  emit('engine.stage.completed', { stage: 'execute', outcome: status });
  emit('engine.stage.completed', { stage: 'evaluate', outcome: evaluation.verdict, score: evaluation.score });
  emit('engine.evaluation.completed', evaluation);
  try {
    appendEvidence(root, {
      id: randomUUID(),
      timestamp: completedAt,
      platform: process.platform,
      node: process.versions.node,
      correlationId: traceId,
      traceId,
      type: 'verification',
      status,
      profile,
      source,
      evaluation,
      environmentFingerprint: environmentSnapshot.fingerprint,
      ...(approvalReceipt ? { approval: approvalReceipt } : {}),
      checks: results.map((item) => ({
        name: item.name,
        status: item.status,
        durationMs: item.durationMs || 0,
        attempts: item.attempts || 0,
      })),
    });
  } catch (cause) {
    evidenceWarning = cause instanceof Error ? cause.message : String(cause);
  }
  emit('engine.stage.completed', { stage: 'trace', outcome: traceWarning ? 'degraded' : 'saved' });
  emit('engine.run.completed', {
    status,
    completedAt,
    durationMs: Math.max(0, Date.parse(completedAt) - Date.parse(startedAt)),
    evidenceSaved: !evidenceWarning,
  });
  return {
    id: traceId,
    traceId,
    status,
    profile,
    source,
    concurrency,
    environmentFingerprint: environmentSnapshot.fingerprint,
    ...(approvalReceipt ? { approval: approvalReceipt } : {}),
    startedAt,
    completedAt,
    durationMs: Math.max(0, Date.parse(completedAt) - Date.parse(startedAt)),
    checks: results.map((item) => ({
      name: item.name,
      status: item.status,
      durationMs: item.durationMs || 0,
      attempts: item.attempts || 0,
      retryCount: item.retryCount || 0,
      exitCode: item.exitCode ?? null,
      errorCode: item.errorCode || null,
      ...(item.error ? { error: item.error } : {}),
      ...(captureOutput && item.output ? { diagnostic: sanitizeDiagnosticText(item.output) } : {}),
    })),
    evaluation,
    evidenceSaved: !evidenceWarning,
    ...(traceWarning ? { traceWarning } : {}),
    ...(evidenceWarning ? { evidenceWarning } : {}),
    ...(error ? { error } : {}),
  };
}

export function readExecutionTrace(projectRoot, traceId) {
  if (typeof traceId !== 'string' || !TRACE_ID.test(traceId)) {
    throw new TypeError('traceId must be a UUID');
  }
  const file = path.join(traceDirectory(projectRoot), traceId + '.jsonl');
  const descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > MAX_TRACE_BYTES) throw new Error('trace must be a regular file below 5 MiB');
    const content = readFileSync(descriptor, 'utf8');
    const events = content.split(/\r?\n/).filter(Boolean);
    if (events.length > MAX_TRACE_EVENTS) throw new Error('trace contains too many events');
    const parsed = events.map((line) => JSON.parse(line));
    if (parsed.some((event) => event.traceId !== traceId)) throw new Error('trace identity does not match its filename');
    const evaluationEvent = [...parsed].reverse().find((event) => event.type === 'engine.evaluation.completed');
    const started = parsed.find((event) => event.type === 'engine.run.started');
    const completed = [...parsed].reverse().find((event) => event.type === 'engine.run.completed');
    return {
      traceId,
      events: parsed.map((event) => {
        if (!['engine.approval.granted', 'verification.approval.granted'].includes(event.type)
          || !event.data || typeof event.data !== 'object' || Array.isArray(event.data)) return event;
        const attribution = {};
        for (const key of ['approved', 'actor', 'method', 'scope', 'approvedAt', 'note']) {
          const value = event.data[key];
          if (typeof value === 'string' || typeof value === 'boolean') attribution[key] = value;
        }
        return { ...event, ...attribution, data: event.data };
      }),
      evaluation: evaluationEvent ? evaluationEvent.data : null,
      startedAt: started ? started.timestamp : null,
      completedAt: completed ? completed.timestamp : null,
      status: completed ? completed.data.status : 'incomplete',
    };
  } finally {
    closeSync(descriptor);
  }
}

export function compareExecutionTraces(projectRoot, baselineTraceId, candidateTraceId, {
  maxRegressions = 0,
  maxScoreDrop = 0,
  maxRuntimeIncreasePercent = 100,
} = {}) {
  if (baselineTraceId === candidateTraceId) {
    throw new TypeError('Baseline and candidate trace IDs must be different.');
  }
  if (!Number.isSafeInteger(maxRegressions) || maxRegressions < 0 || maxRegressions > 1000) {
    throw new RangeError('maxRegressions must be an integer between 0 and 1000.');
  }
  if (!Number.isSafeInteger(maxScoreDrop) || maxScoreDrop < 0 || maxScoreDrop > 100) {
    throw new RangeError('maxScoreDrop must be an integer between 0 and 100.');
  }
  if (!Number.isSafeInteger(maxRuntimeIncreasePercent)
    || maxRuntimeIncreasePercent < 0 || maxRuntimeIncreasePercent > 10000) {
    throw new RangeError('maxRuntimeIncreasePercent must be an integer between 0 and 10000.');
  }
  const baseline = readExecutionTrace(projectRoot, baselineTraceId);
  const candidate = readExecutionTrace(projectRoot, candidateTraceId);
  const checkEvents = (trace) => {
    const checks = new Map();
    for (const event of trace.events) {
      if (!event || typeof event.type !== 'string') continue;
      const data = event.data && typeof event.data === 'object' ? event.data : {};
      if (event.type === 'verification.check.completed' || event.type === 'verification.check.cancelled') {
        if (typeof data.name !== 'string' || !data.name) continue;
        checks.set(data.name, {
          name: data.name,
          status: event.type === 'verification.check.cancelled' ? 'cancelled' : data.status || 'unknown',
          durationMs: Number.isFinite(data.durationMs) && data.durationMs >= 0 ? data.durationMs : null,
          attempts: Number.isSafeInteger(data.attempts) && data.attempts >= 0 ? data.attempts : null,
          retryCount: Number.isSafeInteger(data.retryCount) && data.retryCount >= 0 ? data.retryCount : null,
          exitCode: Number.isSafeInteger(data.exitCode) ? data.exitCode : null,
          errorCode: typeof data.errorCode === 'string' ? data.errorCode : null,
        });
      } else if (event.type === 'verification.check.skipped' && typeof data.name === 'string' && data.name) {
        checks.set(data.name, {
          name: data.name,
          status: 'skipped',
          durationMs: 0,
          attempts: 0,
          retryCount: 0,
          exitCode: null,
          errorCode: null,
        });
      }
    }
    return checks;
  };
  const baselineChecks = checkEvents(baseline);
  const candidateChecks = checkEvents(candidate);
  const passed = (check) => check?.status === 'passed';
  const regressions = [];
  const improvements = [];
  const unchanged = [];
  const added = [];
  const removed = [];

  for (const [name, previous] of baselineChecks) {
    const current = candidateChecks.get(name);
    if (!current) {
      removed.push({ name, previous });
    } else if (passed(previous) && !passed(current)) {
      regressions.push({ name, previous, current });
    } else if (!passed(previous) && passed(current)) {
      improvements.push({ name, previous, current });
    } else {
      unchanged.push({
        name,
        previous,
        current,
        durationDeltaMs: previous.durationMs !== null && current.durationMs !== null
          ? current.durationMs - previous.durationMs : null,
      });
    }
  }
  for (const [name, current] of candidateChecks) {
    if (!baselineChecks.has(name)) added.push({ name, current });
  }

  const baselineScore = Number.isFinite(baseline.evaluation?.score) ? baseline.evaluation.score : null;
  const candidateScore = Number.isFinite(candidate.evaluation?.score) ? candidate.evaluation.score : null;
  const baselineDuration = baseline.events.find((event) => event.type === 'engine.run.completed')?.data?.durationMs ?? null;
  const candidateDuration = candidate.events.find((event) => event.type === 'engine.run.completed')?.data?.durationMs ?? null;
  const baselineGate = baseline.evaluation?.qualityGate === true;
  const candidateGate = candidate.evaluation?.qualityGate === true;
  const scoreDrop = baselineScore !== null && candidateScore !== null
    ? Math.max(0, baselineScore - candidateScore) : null;
  const durationDeltaMs = Number.isFinite(baselineDuration) && Number.isFinite(candidateDuration)
    ? candidateDuration - baselineDuration : null;
  const runtimeIncreasePercent = Number.isFinite(baselineDuration) && baselineDuration > 0
    && Number.isFinite(candidateDuration)
    ? Math.max(0, (candidateDuration - baselineDuration) / baselineDuration * 100)
    : null;
  const thresholds = { maxRegressions, maxScoreDrop, maxRuntimeIncreasePercent };
  const thresholdViolations = [];
  if (regressions.length > maxRegressions) {
    thresholdViolations.push({
      id: 'regression-count',
      actual: regressions.length,
      maximum: maxRegressions,
      detail: regressions.length + ' regression(s) exceed the allowed ' + maxRegressions + '.',
    });
  }
  if (scoreDrop !== null && scoreDrop > maxScoreDrop) {
    thresholdViolations.push({
      id: 'score-drop',
      actual: scoreDrop,
      maximum: maxScoreDrop,
      detail: 'Quality score dropped by ' + scoreDrop + ' point(s); the allowed drop is ' + maxScoreDrop + '.',
    });
  }
  if (runtimeIncreasePercent !== null && runtimeIncreasePercent > maxRuntimeIncreasePercent) {
    thresholdViolations.push({
      id: 'runtime-increase',
      actual: Number(runtimeIncreasePercent.toFixed(2)),
      maximum: maxRuntimeIncreasePercent,
      detail: 'Runtime increased by ' + runtimeIncreasePercent.toFixed(2)
        + '%; the allowed increase is ' + maxRuntimeIncreasePercent + '%.',
    });
  }
  const qualityGateRegressed = baselineGate && !candidateGate;
  const gatePassed = thresholdViolations.length === 0;

  return {
    schemaVersion: 1,
    baseline: {
      traceId: baseline.traceId,
      status: baseline.status,
      startedAt: baseline.startedAt,
      completedAt: baseline.completedAt,
      score: baselineScore,
      qualityGate: baselineGate,
      durationMs: Number.isFinite(baselineDuration) ? baselineDuration : null,
      checkCount: baselineChecks.size,
    },
    candidate: {
      traceId: candidate.traceId,
      status: candidate.status,
      startedAt: candidate.startedAt,
      completedAt: candidate.completedAt,
      score: candidateScore,
      qualityGate: candidateGate,
      durationMs: Number.isFinite(candidateDuration) ? candidateDuration : null,
      checkCount: candidateChecks.size,
    },
    thresholds,
    scoreDelta: baselineScore !== null && candidateScore !== null ? candidateScore - baselineScore : null,
    scoreDrop,
    durationDeltaMs,
    runtimeIncreasePercent,
    qualityGateRegressed,
    gatePassed,
    thresholdViolations,
    statusChanged: baseline.status !== candidate.status,
    summary: {
      regressions: regressions.length,
      improvements: improvements.length,
      unchanged: unchanged.length,
      added: added.length,
      removed: removed.length,
      thresholdViolations: thresholdViolations.length,
    },
    regressions,
    improvements,
    unchanged,
    added,
    removed,
  };
}

export function listExecutionTraces(projectRoot, limit = 20) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError('trace limit must be between 1 and 100');
  }
  const directory = traceDirectory(projectRoot);
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^[0-9a-f-]{36}\.jsonl$/i.test(entry.name))
    .map((entry) => {
      const traceId = entry.name.slice(0, -6);
      const info = statSync(path.join(directory, entry.name));
      return { traceId, modifiedAt: info.mtime.toISOString(), sizeBytes: info.size };
    })
    .sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt))
    .slice(0, limit)
    .map((item) => {
      try {
        const trace = readExecutionTrace(projectRoot, item.traceId);
        return {
          ...item,
          startedAt: trace.startedAt,
          completedAt: trace.completedAt,
          status: trace.status,
          score: trace.evaluation ? trace.evaluation.score : null,
          counts: trace.evaluation ? trace.evaluation.counts : null,
        };
      } catch {
        return { ...item, status: 'unreadable', score: null, counts: null };
      }
    });
}

function regularFile(root, relativePath) {
  try {
    const info = lstatSync(path.join(root, relativePath));
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

function readProjectText(root, relativePath, maximumBytes = 1024 * 1024) {
  const file = path.join(root, relativePath);
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > maximumBytes) return '';
    return readFileSync(descriptor, 'utf8');
  } catch {
    return '';
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function createDeploymentPlan(projectRoot) {
  const root = assertProjectRoot(projectRoot);
  let manifest = null;
  let manifestError = null;
  try {
    manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch (cause) {
    manifestError = cause instanceof Error ? cause.message : String(cause);
  }
  const versionValid = typeof manifest?.version === 'string'
    && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/.test(manifest.version);
  const keyInfoFile = path.join(root, 'Website', 'apt', 'key-info.json');
  let aptMetadata = null;
  try { aptMetadata = JSON.parse(readFileSync(keyInfoFile, 'utf8')); } catch { /* APT may not be configured yet. */ }
  const traces = (() => {
    try { return listExecutionTraces(root, 1); } catch { return []; }
  })();
  let latestEvaluation = null;
  if (traces[0]) {
    try { latestEvaluation = readExecutionTrace(root, traces[0].traceId).evaluation; } catch { /* Keep the preflight blocked. */ }
  }
  let gitState = { available: false, clean: false, detail: 'Git worktree could not be inspected.' };
  try {
    const git = spawnSync(resolveTrustedSystemTool('git'), ['status', '--porcelain', '--untracked-files=all'], {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 5000,
      windowsHide: true,
      shell: false,
      env: {
        PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        HOME: os.homedir(),
        LANG: 'C.UTF-8',
      },
    });
    if (!git.error && git.status === 0) {
      gitState = {
        available: true,
        clean: (git.stdout || '').trim().length === 0,
        detail: (git.stdout || '').trim().length === 0 ? 'No tracked changes' : 'Tracked changes must be reviewed and committed',
      };
    }
  } catch {
    // Keep the clean-worktree gate blocked when a trusted Git executable is unavailable.
  }
  const releaseWorkflow = readProjectText(root, '.github/workflows/release-assets.yml');
  const containerWorkflow = readProjectText(root, '.github/workflows/container-publish.yml');
  const configuredCheck = (id, label, ready, detail) => ({
    id,
    label,
    status: ready ? 'configured' : 'blocked',
    detail,
  });
  const releaseSecurityChecks = [
    configuredCheck(
      'multi-architecture',
      'Multi-architecture image manifest verification',
      regularFile(root, 'scripts/verify-container-manifest.js')
        && containerWorkflow.includes('platforms: linux/amd64,linux/arm64')
        && containerWorkflow.includes('verify-container-manifest.js'),
      'The immutable container digest is checked for linux/amd64 and linux/arm64 in the protected image workflow.'
    ),
    configuredCheck(
      'sbom-vulnerability',
      'SPDX dependency vulnerability gate',
      regularFile(root, 'scripts/check-sbom-vulnerabilities.js')
        && regularFile(root, 'test/sbom-vulnerability-gate.test.js')
        && releaseWorkflow.includes('scripts/check-sbom-vulnerabilities.js'),
      'npm audit findings are reconciled with the generated SPDX SBOM; high and critical findings block publication.'
    ),
    configuredCheck(
      'sbom-license',
      'SPDX licence policy gate',
      regularFile(root, 'scripts/check-license-policy.js')
        && regularFile(root, 'support/license-policy.json')
        && regularFile(root, 'test/license-policy.test.js')
        && releaseWorkflow.includes('scripts/check-license-policy.js'),
      'The signed release workflow enforces the reviewed SPDX allowlist, denylist and exception policy.'
    ),
    configuredCheck(
      'artifact-malware',
      'Release artifact malware scan',
      regularFile(root, 'src/artifact-malware.js')
        && regularFile(root, 'scripts/scan-release-artifacts.js')
        && regularFile(root, 'test/artifact-malware.test.js')
        && releaseWorkflow.includes('scripts/scan-release-artifacts.js')
        && releaseWorkflow.includes('freshclam'),
      'ClamAV scans the npm archive, Debian package and installer assets before signing.'
    ),
    configuredCheck(
      'downloaded-provenance',
      'Downloaded release attestation verifier',
      regularFile(root, 'scripts/verify-build-provenance.js')
        && regularFile(root, 'test/downloaded-release-provenance.test.js')
        && releaseWorkflow.includes('verify:provenance'),
      'Each downloaded release subject can be verified against its SLSA v1 attestation and exact digest.'
    ),
    configuredCheck(
      'post-release-smoke',
      'Post-release smoke-test plan',
      regularFile(root, 'src/release-smoke.js')
        && regularFile(root, 'scripts/post-release-smoke-plan.js')
        && regularFile(root, 'test/release-smoke-plan.test.js'),
      'A version-matched operator plan covers artifacts, provenance, npm install, CLI, GUI, container and APT checks.'
    ),
    configuredCheck(
      'release-health-window',
      'Post-release health observation window',
      regularFile(root, 'src/release-health.js')
        && regularFile(root, 'scripts/observe-release-health.js')
        && regularFile(root, 'support/release-health.example.json')
        && regularFile(root, 'test/release-health.test.js'),
      'A bounded HTTPS observer reports release endpoint availability and P95 latency over a configurable window.'
    ),
  ];
  const lockfilePreflight = inspectProjectNpmLockfile(root, manifest, { required: true });
  const checks = [
    {
      id: 'manifest',
      label: 'Versioned package manifest',
      status: versionValid && manifest?.bin?.forge ? 'ready' : 'blocked',
      detail: versionValid && manifest?.bin?.forge ? ('FORGE ' + manifest.version) : (manifestError || 'A valid semantic version and forge bin entry are required.'),
    },
    {
      id: 'lockfile',
      label: 'Dependency lockfile integrity',
      status: lockfilePreflight.ok ? 'ready' : 'blocked',
      detail: lockfilePreflight.detail,
    },
    {
      id: 'runtime',
      label: 'Runtime compatibility',
      status: manifest?.engines?.node ? 'ready' : 'blocked',
      detail: manifest?.engines?.node ? ('Node.js ' + manifest.engines.node) : 'A Node.js engine range is required.',
    },
    {
      id: 'release-pipeline',
      label: 'Release build and signing workflow',
      status: regularFile(root, '.github/workflows/release-assets.yml') && regularFile(root, 'scripts/build-deb.sh') ? 'ready' : 'blocked',
      detail: 'GitHub Release workflow and Debian package builder',
    },
    {
      id: 'apt-pipeline',
      label: 'Signed APT repository pipeline',
      status: regularFile(root, '.github/workflows/deploy-pages.yml') && regularFile(root, 'scripts/build-apt-repo.sh') ? 'ready' : 'blocked',
      detail: 'Pages deployment and detached InRelease signatures',
    },
    {
      id: 'verification',
      label: 'Latest engine evaluation',
      status: latestEvaluation?.qualityGate === true ? 'ready' : 'blocked',
      detail: latestEvaluation ? ('Latest quality score: ' + latestEvaluation.score + '/100 (' + latestEvaluation.verdict + ')') : 'Run the engine and pass every check before promoting a release.',
    },
    {
      id: 'git',
      label: 'Clean Git worktree',
      status: gitState.available && gitState.clean ? 'ready' : 'blocked',
      detail: gitState.detail,
    },
    ...releaseSecurityChecks,
    {
      id: 'apt-key',
      label: 'Published APT signing pins',
      status: aptMetadata?.status === 'active' && /^[a-f0-9]{64}$/i.test(aptMetadata.keySha256 || '')
        && /^[a-f0-9]{40,64}$/i.test(aptMetadata.keyFingerprint || '') ? 'ready' : 'pending',
      detail: aptMetadata?.status === 'active'
        ? 'Archive key fingerprint and SHA-256 pins are published.'
        : 'Configure GitHub Actions secrets FORGE_APT_SIGNING_PRIVATE_KEY and FORGE_APT_SIGNING_PASSPHRASE, variables FORGE_APT_SIGNING_KEY_ID and FORGE_APT_KEY_FINGERPRINT, enable FORGE_APT_REPOSITORY_ENABLED, then complete an approved signed release and Pages deployment. Keep the APT archive key separate from the release signing key.',
    },
    {
      id: 'approval',
      label: 'Protected release approval',
      status: 'pending',
      detail: 'A human must approve the protected GitHub Release and Pages environments.',
    },
  ];
  const byId = new Map(checks.map((check) => [check.id, check]));
  const targetDefinitions = [
    {
      id: 'npm',
      name: 'npm package registry',
      description: 'Versioned npm archive, SBOM, vulnerability and licence review, malware scan and provenance.',
      gates: ['manifest', 'lockfile', 'runtime', 'release-pipeline', 'verification', 'git', 'sbom-vulnerability', 'sbom-license', 'artifact-malware', 'downloaded-provenance', 'approval'],
    },
    {
      id: 'debian',
      name: 'Debian package',
      description: 'Local Debian package build followed by the same source, verification and artifact-security gates.',
      gates: ['manifest', 'lockfile', 'runtime', 'release-pipeline', 'verification', 'git', 'artifact-malware', 'approval'],
    },
    {
      id: 'oci',
      name: 'OCI container registry',
      description: 'Immutable multi-architecture image digest with SBOM, provenance and protected publication approval.',
      gates: ['manifest', 'lockfile', 'runtime', 'verification', 'git', 'multi-architecture', 'sbom-vulnerability', 'sbom-license', 'artifact-malware', 'downloaded-provenance', 'approval'],
    },
    {
      id: 'apt',
      name: 'Signed APT repository',
      description: 'Debian repository metadata and detached InRelease signature under protected Pages approval.',
      gates: ['manifest', 'lockfile', 'runtime', 'apt-pipeline', 'verification', 'git', 'sbom-vulnerability', 'sbom-license', 'artifact-malware', 'downloaded-provenance', 'apt-key', 'approval'],
    },
  ];
  const targets = targetDefinitions.map((definition) => {
    const gates = definition.gates.map((id) => byId.get(id) || {
      id,
      label: id,
      status: 'blocked',
      detail: 'Required deployment gate is not present in the workspace preflight.',
    });
    const blockers = gates.filter((gate) => gate.status === 'blocked');
    const pending = gates.filter((gate) => gate.status === 'pending');
    const ready = blockers.length === 0 && pending.length === 0
      && gates.every((gate) => gate.status === 'ready' || gate.status === 'configured');
    return {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      mode: 'preflight-only',
      publishPerformed: false,
      signedRequired: definition.id !== 'debian',
      humanApprovalRequired: true,
      ready,
      status: blockers.length ? 'blocked' : pending.length ? 'pending' : 'ready',
      gateCount: gates.length,
      readyGateCount: gates.filter((gate) => gate.status === 'ready' || gate.status === 'configured').length,
      blockers,
      pending,
      gates,
      nextAction: blockers[0]?.detail || pending[0]?.detail
        || 'All local readiness gates pass; continue only through the protected, human-approved publication workflow.',
    };
  });
  return {
    schemaVersion: 1,
    mode: 'preflight-only',
    publishPerformed: false,
    ready: checks.every((check) => check.status === 'ready'),
    releaseVersion: versionValid ? manifest.version : null,
    checks,
    targets,
    nextAction: 'Review each target gate, pass blocked checks, configure the protected APT signing pins, then use the approved publication workflow. This local preflight never publishes.',
  };
}

export { createReleaseCandidatePlan, buildReleaseCandidate, listReleaseCandidates, verifyReleaseCandidate } from './candidate.js';
