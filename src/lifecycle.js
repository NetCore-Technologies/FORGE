import { discoverVerificationHooks } from './hooks.js';
import { validateApprovalReceipt } from './approval.js';
import { runVerificationPlanAsync } from './verify.js';

function terminalFailure(results) {
  return results.some((item) => ['failed', 'error', 'cancelled', 'skipped'].includes(item.status));
}

function skipped(step, reason) {
  return {
    name: step.name,
    status: 'skipped',
    exitCode: null,
    signal: null,
    durationMs: 0,
    attempts: 0,
    retryCount: 0,
    error: reason,
    output: undefined,
  };
}

export async function runVerificationLifecycleAsync(steps, projectRoot, options = {}) {
  if (!Array.isArray(steps)) throw new TypeError('verification steps must be an array.');
  const {
    hooks: suppliedHooks,
    maxChecksPerRun = 500,
    timeoutSeconds,
    approval,
    approvalScope = 'verification-run',
    ...runnerOptions
  } = options;
  const hooks = suppliedHooks || discoverVerificationHooks(projectRoot, {
    timeoutSeconds: Number.isSafeInteger(timeoutSeconds) && timeoutSeconds > 0 ? timeoutSeconds : 120,
  });
  if (!hooks || !Array.isArray(hooks.preVerification) || !Array.isArray(hooks.postVerification)) {
    throw new TypeError('verification hooks must define preVerification and postVerification arrays.');
  }
  if (!Number.isSafeInteger(maxChecksPerRun) || maxChecksPerRun < 1 || maxChecksPerRun > 500) {
    throw new RangeError('maxChecksPerRun must be between 1 and 500.');
  }
  const hookCount = hooks.preVerification.length + hooks.postVerification.length;
  if (steps.length + hookCount > maxChecksPerRun || steps.length + hookCount > 500) {
    throw new RangeError('verification checks and hooks exceed this project\'s limit of ' + maxChecksPerRun + ' total steps.');
  }
  const approvalReceipt = approval === undefined || approval === null
    ? null : validateApprovalReceipt(approval, { scope: approvalScope });
  if (hooks.requireApproval && !approvalReceipt) {
    throw new Error('This workspace requires an explicit manual approval. Review the plan and approve the run before continuing.');
  }
  const signal = runnerOptions.signal;
  const onEvent = runnerOptions.onEvent;
  const correlationId = runnerOptions.correlationId;
  const emit = (event) => {
    if (onEvent) onEvent({
      ...event,
      ...(correlationId ? { correlationId } : {}),
      timestamp: new Date().toISOString(),
    });
  };
  if (approvalReceipt) {
    emit({
      type: 'verification.approval.granted',
      ...approvalReceipt,
    });
  }
  const hookTimeoutMs = Number.isSafeInteger(runnerOptions.timeoutMs) && runnerOptions.timeoutMs > 0
    ? runnerOptions.timeoutMs
    : Number.isSafeInteger(timeoutSeconds) && timeoutSeconds > 0 ? timeoutSeconds * 1000 : undefined;

  const runHookPhase = async (phase, hookSteps) => {
    if (!hookSteps.length) return [];
    emit({ type: 'verification.hooks.phase.started', phase, count: hookSteps.length });
    const results = await runVerificationPlanAsync(hookSteps, projectRoot, {
      ...runnerOptions,
      timeoutMs: hookTimeoutMs,
      retries: 0,
      concurrency: 1,
      failFast: true,
    });
    emit({
      type: 'verification.hooks.phase.completed',
      phase,
      count: results.length,
      outcome: terminalFailure(results) ? 'failed' : 'passed',
    });
    return results;
  };

  const preResults = await runHookPhase('preVerification', hooks.preVerification);
  const preFailed = terminalFailure(preResults);
  let checkResults;
  if (signal?.aborted) {
    checkResults = steps.map((step) => skipped(step, 'Skipped because verification was cancelled before checks started.'));
    for (const result of checkResults) emit({
      type: 'verification.check.skipped', name: result.name, status: 'skipped', reason: 'cancelled',
    });
  } else if (preFailed) {
    checkResults = steps.map((step) => skipped(step, 'Skipped because a pre-verification hook did not pass.'));
    for (const result of checkResults) emit({
      type: 'verification.check.skipped', name: result.name, status: 'skipped', reason: 'pre-verification-hook-failed',
    });
  } else {
    checkResults = await runVerificationPlanAsync(steps, projectRoot, runnerOptions);
  }

  let postResults = [];
  if (hooks.postVerification.length) {
    if (signal?.aborted) {
      postResults = hooks.postVerification.map((step) => skipped(step, 'Skipped because verification was cancelled.'));
      for (const result of postResults) emit({
        type: 'verification.check.skipped', name: result.name, status: 'skipped', reason: 'cancelled',
      });
      emit({
        type: 'verification.hooks.phase.completed',
        phase: 'postVerification',
        count: postResults.length,
        outcome: 'skipped',
      });
    } else {
      postResults = await runHookPhase('postVerification', hooks.postVerification);
    }
  }

  return [...preResults, ...checkResults, ...postResults];
}
