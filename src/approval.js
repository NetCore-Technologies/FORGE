const METHOD = new Set(['control-center', 'cli-flag', 'python-sdk']);
const SCOPE = new Set(['verification-run', 'saved-profile', 'engine-run']);

export function createApprovalReceipt({
  actor,
  method,
  scope = 'verification-run',
  approvedAt = new Date().toISOString(),
  note = '',
} = {}) {
  if (typeof actor !== 'string' || !actor.trim() || actor.trim().length > 80
    || /[\u0000-\u001f\u007f]/.test(actor)
    || /\\(?:[nrtbfv]|u[0-9a-f]{4}|x[0-9a-f]{2})/i.test(actor)) {
    throw new TypeError('Approval actor must be a non-empty local account or operating-system user identifier without control characters (maximum 80 characters).');
  }
  if (!METHOD.has(method)) throw new TypeError('Approval method must be control-center, cli-flag or python-sdk.');
  if (!SCOPE.has(scope)) throw new TypeError('Approval scope is not supported.');
  if (typeof approvedAt !== 'string' || Number.isNaN(Date.parse(approvedAt))) {
    throw new TypeError('Approval timestamp must be a valid ISO date string.');
  }
  if (typeof note !== 'string' || note.length > 240) {
    throw new TypeError('Approval note must be at most 240 characters.');
  }
  return Object.freeze({
    approved: true,
    actor: actor.trim(),
    method,
    scope,
    approvedAt: new Date(approvedAt).toISOString(),
    ...(note.trim() ? { note: note.trim() } : {}),
  });
}

export function validateApprovalReceipt(value, { scope } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.approved !== true) {
    throw new Error('This workspace requires an explicit manual approval before verification can start.');
  }
  const receipt = createApprovalReceipt(value);
  if (scope && receipt.scope !== scope) {
    throw new Error('The supplied approval receipt does not cover this execution scope.');
  }
  return receipt;
}
