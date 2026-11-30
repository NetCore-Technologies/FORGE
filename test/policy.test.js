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

function referenceMatch(pattern, value, patternIndex = 0, valueIndex = 0, memo = new Map()) {
  const key = `${patternIndex}:${valueIndex}`;
  if (memo.has(key)) return memo.get(key);
  let result;
  if (patternIndex === pattern.length) {
    result = valueIndex === value.length;
  } else if (pattern[patternIndex] === '*') {
    result = referenceMatch(pattern, value, patternIndex + 1, valueIndex, memo)
      || (valueIndex < value.length && referenceMatch(pattern, value, patternIndex, valueIndex + 1, memo));
  } else if (pattern[patternIndex] === '?') {
    result = valueIndex < value.length && referenceMatch(pattern, value, patternIndex + 1, valueIndex + 1, memo);
  } else {
    result = valueIndex < value.length
      && pattern[patternIndex] === value[valueIndex]
      && referenceMatch(pattern, value, patternIndex + 1, valueIndex + 1, memo);
  }
  memo.set(key, result);
  return result;
}


test('glob algorithm agrees with a reference matcher over exhaustive short patterns', () => {
  const patterns = [];
  function generatePatterns(prefix, remaining) {
    patterns.push(prefix);
    if (remaining === 0) return;
    for (const token of ['a', 'b', '*', '?']) generatePatterns(prefix + token, remaining - 1);
  }
  const values = [];
  function generateValues(prefix, remaining) {
    values.push(prefix);
    if (remaining === 0) return;
    for (const character of ['a', 'b']) generateValues(prefix + character, remaining - 1);
  }
  generatePatterns('a', 4);
  generateValues('a', 4);
  for (const pattern of patterns) {
    for (const value of values) {
      assert.equal(
        matchesToolPattern(pattern, value),
        referenceMatch(pattern, value),
        `pattern=${pattern} value=${value}`,
      );
    }
  }
});

test('glob matcher handles maximum-length tool identifiers and repeated stars', () => {
  const tool = 'a' + 'b'.repeat(126) + 'z';
  assert.equal(tool.length, 128);
  assert.equal(matchesToolPattern('a*b*z', tool), true);
  assert.equal(matchesToolPattern('a**?z', tool), true);
  assert.equal(matchesToolPattern('a*?x', tool), false);
});
