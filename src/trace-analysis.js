const MAX_DIAGNOSTIC_CHARS = 3000;

export function sanitizeDiagnosticText(value, maximum = MAX_DIAGNOSTIC_CHARS) {
  if (typeof value !== 'string' || !Number.isSafeInteger(maximum) || maximum < 1 || maximum > 4000) return '';
  const text = value
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED TOKEN]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED ACCESS KEY]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED JWT]')
    .replace(/\b(password|passwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|authorization)\b\s*([:=])\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      (_match, label, separator) => label + separator + '[REDACTED]');
  return text.length > maximum ? text.slice(0, maximum) + '\n[diagnostic truncated]' : text;
}

function safeCheckName(value) {
  if (typeof value !== 'string') return 'unnamed check';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 128) || 'unnamed check';
}

function causeFor(errorCode, exitCode) {
  const code = typeof errorCode === 'string' ? errorCode.toUpperCase() : '';
  if (code === 'ENOENT') return 'The executable was not found. Check that the required tool is installed and available on the FORGE process PATH.';
  if (code === 'EACCES' || code === 'EPERM') return 'The process could not access a required file or executable. Review permissions and the workspace path.';
  if (code === 'ETIMEDOUT' || code === 'TIMEOUT') return 'The check exceeded its time limit. Inspect the diagnostic tail and consider a higher timeout only after confirming it is expected to take longer.';
  if (code === 'EOUTPUTLIMIT' || code === 'OUTPUT_LIMIT') return 'The process exceeded the output capture limit. Reduce verbose logging or inspect the tool output directly.';
  if (code === 'ECANCELED' || code === 'ABORT_ERR') return 'The process was cancelled before it completed.';
  if (Number.isSafeInteger(exitCode) && exitCode !== 0) return 'The command ran but returned a non-zero exit code. Review the redacted diagnostic tail for the assertion, compiler error or failing task.';
  return 'The check did not complete successfully. Inspect the event sequence and diagnostic tail, then rerun only after reviewing the command.';
}

export function summarizeExecutionTrace(trace) {
  if (!trace || typeof trace !== 'object' || !Array.isArray(trace.events)
    || trace.events.length > 10000 || typeof trace.traceId !== 'string') {
    throw new TypeError('A valid execution trace is required.');
  }
  const checks = new Map();
  let engineError = false;
  for (const event of trace.events) {
    if (!event || typeof event.type !== 'string') continue;
    const data = event.data && typeof event.data === 'object' ? event.data : {};
    if (event.type === 'engine.execution.error') engineError = true;
    if (!['verification.check.completed', 'verification.check.cancelled', 'verification.check.skipped'].includes(event.type)) continue;
    if (typeof data.name !== 'string') continue;
    const status = event.type === 'verification.check.cancelled' ? 'cancelled'
      : event.type === 'verification.check.skipped' ? 'skipped'
        : typeof data.status === 'string' ? data.status : 'unknown';
    const diagnostic = sanitizeDiagnosticText(data.diagnostic);
    checks.set(data.name, {
      name: safeCheckName(data.name),
      status,
      durationMs: Number.isFinite(data.durationMs) && data.durationMs >= 0 ? data.durationMs : 0,
      attempts: Number.isSafeInteger(data.attempts) && data.attempts >= 0 ? data.attempts : 0,
      retryCount: Number.isSafeInteger(data.retryCount) && data.retryCount >= 0 ? data.retryCount : 0,
      exitCode: Number.isSafeInteger(data.exitCode) ? data.exitCode : null,
      errorCode: typeof data.errorCode === 'string' ? data.errorCode.slice(0, 64) : null,
      ...(diagnostic ? { diagnostic } : {}),
    });
  }
  const values = [...checks.values()];
  const counts = {
    total: values.length,
    passed: values.filter((item) => item.status === 'passed').length,
    failed: values.filter((item) => item.status === 'failed').length,
    errors: values.filter((item) => item.status === 'error').length,
    cancelled: values.filter((item) => item.status === 'cancelled').length,
    skipped: values.filter((item) => item.status === 'skipped').length,
  };
  const failedChecks = values.filter((item) => ['failed', 'error', 'cancelled'].includes(item.status));
  const recommendations = failedChecks.map((item) => ({
    check: item.name,
    cause: causeFor(item.errorCode, item.exitCode),
    hasDiagnostic: Boolean(item.diagnostic),
  }));
  if (counts.skipped > 0) recommendations.push({
    check: 'verification plan',
    cause: 'Some checks were skipped. Review their skip reasons and make sure the selected profile covers the required project validation.',
    hasDiagnostic: false,
  });
  if (engineError && recommendations.length === 0) recommendations.push({
    check: 'execution engine',
    cause: 'The engine stopped before a check result was recorded. Inspect the final engine events for cancellation, workspace access or trace-storage errors.',
    hasDiagnostic: false,
  });
  const evaluation = trace.evaluation && typeof trace.evaluation === 'object' ? trace.evaluation : {};
  const score = Number.isFinite(evaluation.score) ? evaluation.score : null;
  const status = typeof trace.status === 'string' ? trace.status : 'unknown';
  const headline = failedChecks.length
    ? failedChecks.length + ' check(s) did not pass; review the identified causes before retrying.'
    : counts.total > 0 && counts.passed === counts.total
      ? 'All recorded checks passed. Review the score and compare this trace with a known-good baseline.'
      : 'The trace contains no completed checks. Inspect the event sequence to determine why execution did not finish.';
  return {
    schemaVersion: 1,
    traceId: trace.traceId,
    status,
    score,
    headline,
    counts,
    durationMs: Math.max(0, ...trace.events.map((event) =>
      event && event.type === 'engine.run.completed' && Number.isFinite(event.data?.durationMs)
        ? event.data.durationMs : 0)),
    checks: values,
    failedChecks,
    recommendations,
    diagnosticsCaptured: values.some((item) => Boolean(item.diagnostic)),
    source: 'local-trace-events',
  };
}
