import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultPolicy, evaluateToolPolicy, matchesToolPattern, normalizePolicy } from '../src/policy.js';

test('default policy is versioned and deny-by-default', () => {
  assert.deepEqual(createDefaultPolicy(), { version: 2, default: 'deny', allow: [], deny: [] });
  assert.equal(evaluateToolPolicy(createDefaultPolicy(), 'filesystem.read').decision, 'deny');
});

test('legacy version 1 policy remains readable', () => {
  const policy = normalizePolicy({ version: 1, default: 'deny', allow: ['filesystem.read'], deny: [] });
  assert.equal(policy.version, 2);
  assert.equal(evaluateToolPolicy(policy, 'filesystem.read').decision, 'allow');
});

test('glob matching supports anchored star and one-character wildcard', () => {
  assert.equal(matchesToolPattern('filesystem.*', 'filesystem.read'), true);
  assert.equal(matchesToolPattern('filesystem.secret*', 'filesystem.secret.read'), true);
  assert.equal(matchesToolPattern('network.?ead', 'network.read'), true);
  assert.equal(matchesToolPattern('filesystem.*', 'other.filesystem.read'), false);
  assert.equal(matchesToolPattern('filesystem.*', 'filesystem'), false);
});

test('explicit deny patterns override broad allow patterns', () => {
  const policy = normalizePolicy({ version: 2, default: 'deny', allow: ['filesystem.*'], deny: ['filesystem.secret*'] });
  assert.equal(evaluateToolPolicy(policy, 'filesystem.read').decision, 'allow');
  assert.deepEqual(evaluateToolPolicy(policy, 'filesystem.secret.read'), {
    decision: 'deny', reason: 'explicit-deny', matchedRule: 'filesystem.secret*',
  });
});

test('the most specific matching rule is returned', () => {
  const policy = normalizePolicy({ version: 2, default: 'deny', allow: ['filesystem.*', 'filesystem.read'], deny: [] });
  assert.equal(evaluateToolPolicy(policy, 'filesystem.read').matchedRule, 'filesystem.read');
});

test('unsupported versions and path-like patterns are rejected', () => {
  assert.throws(() => normalizePolicy({ version: 3, default: 'deny', allow: [], deny: [] }), /version 1 or 2/);
  assert.throws(() => normalizePolicy({ version: 2, default: 'deny', allow: ['../secret'], deny: [] }), /valid tool names or patterns/);
});
