import { sanitizeDiagnosticText, summarizeExecutionTrace } from './trace-analysis.js';
import { sanitizeEnvironmentSnapshot } from './environment-snapshot.js';

const FORMATS = new Set(['json', 'csv', 'junit']);
const MAX_EXPORT_BYTES = 2 * 1024 * 1024;
const RESOURCE_BUDGET_KEYS = [
  'maxConcurrency',
  'maxCheckTimeoutSeconds',
  'maxOutputBytes',
  'maxChecksPerRun',
];

function boundedExport(value) {
  if (Buffer.byteLength(value, 'utf8') > MAX_EXPORT_BYTES) {
    throw new RangeError('Export exceeds the 2 MiB size limit; select fewer checks or export a smaller trace.');
  }
  return value;
}

function safeText(value, maximum = 512) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, maximum);
}

function safeResourceBudget(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(RESOURCE_BUDGET_KEYS
    .filter((key) => Number.isSafeInteger(value[key]) && value[key] >= 1)
    .map((key) => [key, value[key]]));
}

function csv(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^\s*[=+@]/.test(text) || /^\s*-[A-Za-z]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function xml(value) {
  const replacements = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
  return String(value ?? '').replace(/[&<>"']/g, (character) => replacements[character]);
}

function traceChecks(trace) {
  if (!trace || typeof trace !== 'object' || Array.isArray(trace)
    || typeof trace.traceId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(trace.traceId)
    || !['passed', 'failed', 'cancelled', 'error', 'incomplete'].includes(trace.status)
    || !Array.isArray(trace.events) || trace.events.length > 20_000) {
    throw new TypeError('A valid execution trace is required.');
  }
  const summary = summarizeExecutionTrace(trace);
  if (summary.traceId !== trace.traceId || !Array.isArray(summary.checks)) {
    throw new TypeError('The execution trace summary is invalid.');
  }
  const approvalEvent = [...trace.events].reverse().find((event) => event?.type === 'engine.approval.granted');
  const approvalData = approvalEvent?.data;
  const approval = approvalData?.approved === true
    && typeof approvalData.actor === 'string'
    && ['control-center', 'cli-flag', 'python-sdk'].includes(approvalData.method)
    && typeof approvalData.scope === 'string'
    && typeof approvalData.approvedAt === 'string'
    ? {
      approved: true,
      actor: safeText(approvalData.actor, 80),
      method: approvalData.method,
      scope: approvalData.scope,
      approvedAt: approvalData.approvedAt,
      ...(typeof approvalData.note === 'string' ? { note: safeText(approvalData.note, 240) } : {}),
    } : null;
  return { summary, checks: summary.checks, approval };
}

export function serializeExecutionPlan(plan) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.checks)
    || plan.checks.length > 500 || !Array.isArray(plan.stages)) {
    throw new TypeError('A valid inferred execution plan is required.');
  }
  const payload = {
    schemaVersion: 1,
    type: 'forge.execution-plan',
    exportedAt: new Date().toISOString(),
    engine: safeText(plan.engine, 120),
    mode: safeText(plan.mode, 40),
    profile: safeText(plan.profile, 64),
    timeoutSeconds: Number.isSafeInteger(plan.timeoutSeconds) ? plan.timeoutSeconds : null,
    retries: Number.isSafeInteger(plan.retries) ? plan.retries : null,
    concurrency: Number.isSafeInteger(plan.concurrency) ? plan.concurrency : 1,
    approvalRequired: plan.approvalRequired === true,
    resourceBudget: safeResourceBudget(plan.resourceBudget),
    ...(sanitizeEnvironmentSnapshot(plan.environmentSnapshot)
      ? { environmentSnapshot: sanitizeEnvironmentSnapshot(plan.environmentSnapshot) } : {}),
    stages: plan.stages.slice(0, 32).map((stage) => ({
      id: safeText(stage?.id, 48),
      label: safeText(stage?.label, 120),
      mode: safeText(stage?.mode, 48),
    })),
    totalHooks: Number.isSafeInteger(plan.totalHooks) ? plan.totalHooks : 0,
    hooks: {
      preVerification: Array.isArray(plan.hooks?.preVerification)
        ? plan.hooks.preVerification.slice(0, 8).map((hook) => ({
          name: safeText(hook?.name, 128),
          scriptName: safeText(hook?.scriptName, 100),
          command: sanitizeDiagnosticText(safeText(hook?.command, 128), 128),
          args: Array.isArray(hook?.args) ? hook.args.slice(0, 8).map((arg) => sanitizeDiagnosticText(safeText(String(arg), 128), 128)) : [],
        })) : [],
      postVerification: Array.isArray(plan.hooks?.postVerification)
        ? plan.hooks.postVerification.slice(0, 8).map((hook) => ({
          name: safeText(hook?.name, 128),
          scriptName: safeText(hook?.scriptName, 100),
          command: sanitizeDiagnosticText(safeText(hook?.command, 128), 128),
          args: Array.isArray(hook?.args) ? hook.args.slice(0, 8).map((arg) => sanitizeDiagnosticText(safeText(String(arg), 128), 128)) : [],
        })) : [],
    },
    checks: plan.checks.map((check) => ({
      name: safeText(check?.name, 128),
      adapter: safeText(check?.adapter, 64),
      command: sanitizeDiagnosticText(safeText(check?.command, 2048), 2048),
      args: Array.isArray(check?.args)
        ? check.args.slice(0, 100).map((arg) => sanitizeDiagnosticText(safeText(String(arg), 2048), 2048))
        : [],
      timeoutMs: Number.isSafeInteger(check?.timeoutMs) ? check.timeoutMs : null,
      retryBudget: Number.isSafeInteger(check?.retryBudget) ? check.retryBudget : null,
      enabled: check?.enabled !== false,
      ...(typeof check?.skipReason === 'string' ? { skipReason: safeText(check.skipReason, 240) } : {}),
      ...(Array.isArray(check?.dependsOn) ? { dependsOn: check.dependsOn.slice(0, 100).map((name) => safeText(name, 128)) } : {}),
      ...(check?.condition && typeof check.condition === 'object' ? {
        condition: {
          ...(typeof check.condition.exists === 'string' ? { exists: safeText(check.condition.exists, 240) } : {}),
          ...(Array.isArray(check.condition.allExists) ? { allExists: check.condition.allExists.slice(0, 20).map((item) => safeText(item, 240)) } : {}),
          ...(Array.isArray(check.condition.anyExists) ? { anyExists: check.condition.anyExists.slice(0, 20).map((item) => safeText(item, 240)) } : {}),
          ...(Array.isArray(check.condition.platforms) ? { platforms: check.condition.platforms.slice(0, 7).map((item) => safeText(item, 16)) } : {}),
        },
      } : {}),
    })),
  };
  return boundedExport(JSON.stringify(payload, null, 2) + '\n');
}

export function serializeExecutionTrace(trace, format = 'json') {
  if (!FORMATS.has(format)) throw new TypeError('Trace export format must be json, csv or junit.');
  const { summary, checks, approval } = traceChecks(trace);
  const environmentEvent = [...trace.events].reverse()
    .find((event) => event?.type === 'engine.environment.snapshot');
  const environmentSnapshot = sanitizeEnvironmentSnapshot(environmentEvent?.data);
  if (format === 'json') {
    return boundedExport(JSON.stringify({
      schemaVersion: 1,
      type: 'forge.execution-result',
      exportedAt: new Date().toISOString(),
      traceId: summary.traceId,
      status: summary.status,
      score: summary.score,
      headline: summary.headline,
      counts: summary.counts,
      durationMs: summary.durationMs,
      startedAt: trace.startedAt,
      completedAt: trace.completedAt,
      diagnosticsCaptured: summary.diagnosticsCaptured,
      ...(environmentSnapshot ? { environmentSnapshot } : {}),
      ...(approval ? { approval } : {}),
      checks,
      failedChecks: summary.failedChecks,
      recommendations: summary.recommendations,
    }, null, 2) + '\n');
  }
  if (format === 'csv') {
    const headers = ['traceId', 'check', 'status', 'durationMs', 'attempts', 'retryCount', 'exitCode', 'errorCode', 'approved', 'approver', 'approvalMethod', 'approvedAt'];
    const rows = checks.map((check) => [
      summary.traceId, check.name, check.status, check.durationMs,
      check.attempts, check.retryCount, check.exitCode, check.errorCode,
      approval ? 'true' : 'false', approval?.actor || '', approval?.method || '', approval?.approvedAt || '',
    ].map((value, index) => (index === 8 ? String(value) : csv(value))).join(','));
    return boundedExport([headers.join(','), ...rows, ''].join('\n'));
  }
  const failures = checks.filter((check) => check.status === 'failed').length;
  const errors = checks.filter((check) => check.status === 'error').length;
  const skipped = checks.filter((check) => ['skipped', 'cancelled'].includes(check.status)).length;
  const approvalProperties = approval ? [
    '<property name="approval.required" value="true"/>',
    '<property name="approval.approved" value="true"/>',
    '<property name="approval.actor" value="' + xml(approval.actor) + '"/>',
    '<property name="approval.method" value="' + xml(approval.method) + '"/>',
    '<property name="approval.scope" value="' + xml(approval.scope) + '"/>',
    '<property name="approval.approvedAt" value="' + xml(approval.approvedAt) + '"/>',
  ].join('') : '<property name="approval.required" value="false"/>';
  const cases = checks.map((check) => {
    const identity = 'classname="FORGE" name="' + xml(check.name) + '" time="'
      + (check.durationMs / 1000).toFixed(3) + '"';
    if (check.status === 'failed') {
      return '  <testcase ' + identity + '><failure message="Verification check failed" type="verification-failure"/></testcase>';
    }
    if (check.status === 'error') {
      return '  <testcase ' + identity + '><error message="' + xml(check.errorCode || 'Execution error')
        + '" type="verification-error"/></testcase>';
    }
    if (['skipped', 'cancelled'].includes(check.status)) {
      return '  <testcase ' + identity + '><skipped message="' + xml(check.status) + '"/></testcase>';
    }
    return '  <testcase ' + identity + '/>';
  }).join('\n');
  return boundedExport([
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<testsuite name="FORGE execution" id="' + xml(summary.traceId) + '" tests="' + checks.length
      + '" failures="' + failures + '" errors="' + errors + '" skipped="' + skipped
      + '" time="' + (summary.durationMs / 1000).toFixed(3) + '">',
    '<properties>' + approvalProperties + '</properties>',
    cases,
    '</testsuite>',
    '',
  ].join('\n'));
}
