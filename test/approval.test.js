import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createApprovalReceipt, validateApprovalReceipt,
} from '../src/approval.js';

test('manual approval receipts validate owner, method, scope and timestamp', () => {
  const receipt = createApprovalReceipt({
    actor: 'forge-owner',
    method: 'control-center',
    scope: 'verification-run',
    approvedAt: '2026-11-29T10:00:00.000Z',
    note: 'Reviewed the selected checks and lifecycle hooks.',
  });
  assert.deepEqual(receipt, {
    approved: true,
    actor: 'forge-owner',
    method: 'control-center',
    scope: 'verification-run',
    approvedAt: '2026-11-29T10:00:00.000Z',
    note: 'Reviewed the selected checks and lifecycle hooks.',
  });
  assert.deepEqual(validateApprovalReceipt(receipt, { scope: 'verification-run' }), receipt);
  assert.throws(() => validateApprovalReceipt(receipt, { scope: 'saved-profile' }), /does not cover/);
});

test('manual approvals reject unsafe identity fields and unapproved values', () => {
  for (const value of [
    { actor: '', method: 'control-center' },
    { actor: 'owner\\nforged', method: 'control-center' },
    { actor: 'owner', method: 'unknown' },
    { actor: 'owner', method: 'control-center', scope: 'arbitrary' },
    { actor: 'owner', method: 'cli-flag', approvedAt: 'not-a-date' },
    { actor: 'owner', method: 'python-sdk', note: 'x'.repeat(241) },
  ]) {
    assert.throws(() => createApprovalReceipt(value));
  }
  assert.throws(() => validateApprovalReceipt({ approved: false }), /explicit manual approval/);
});
