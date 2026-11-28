const TOOL_NAME = /^[a-z0-9][a-z0-9._:-]{0,127}$/;
const TOOL_PATTERN = /^[a-z0-9][a-z0-9._:*?-]{0,127}$/;

export function isToolName(value) {
  return typeof value === 'string' && TOOL_NAME.test(value);
}

export function isToolPattern(value) {
  return typeof value === 'string' && TOOL_PATTERN.test(value);
}

export function createDefaultPolicy() {
  return { version: 2, default: 'deny', allow: [], deny: [] };
}

export function normalizePolicy(value) {
  if (!value || typeof value !== 'object' || ![1, 2].includes(value.version)
    || !['allow', 'deny'].includes(value.default)) {
    throw new Error('policy must use version 1 or 2 and a default of "allow" or "deny"');
  }
  for (const key of ['allow', 'deny']) {
    const validRule = value.version === 1 ? isToolName : isToolPattern;
    if (!Array.isArray(value[key]) || value[key].some((rule) => !validRule(rule))) {
      throw new Error(`policy ${key} must be an array of valid tool names or patterns`);
    }
  }
  return {
    version: 2,
    default: value.default,
    allow: [...new Set(value.allow)].sort(),
    deny: [...new Set(value.deny)].sort(),
  };
}

export function matchesToolPattern(pattern, toolName) {
  if (!isToolPattern(pattern) || !isToolName(toolName)) return false;
  let patternIndex = 0;
  let valueIndex = 0;
  let lastStar = -1;
  let retryIndex = 0;
  while (valueIndex < toolName.length) {
    const token = pattern[patternIndex];
    if (token === '?' || token === toolName[valueIndex]) {
      patternIndex += 1;
      valueIndex += 1;
    } else if (token === '*') {
      lastStar = patternIndex++;
      retryIndex = valueIndex;
    } else if (lastStar !== -1) {
      patternIndex = lastStar + 1;
      valueIndex = ++retryIndex;
    } else {
      return false;
    }
  }
  while (pattern[patternIndex] === '*') patternIndex += 1;
  return patternIndex === pattern.length;
}

function specificity(pattern) {
  return [...pattern].filter((character) => character !== '*' && character !== '?').length;
}

function matchingRule(rules, toolName) {
  return rules.filter((rule) => matchesToolPattern(rule, toolName))
    .sort((left, right) => specificity(right) - specificity(left) || left.localeCompare(right))[0] ?? null;
}

export function evaluateToolPolicy(policy, toolName) {
  if (!isToolName(toolName)) throw new Error('tool name must be a valid tool identifier');
  const deniedBy = matchingRule(policy.deny, toolName);
  if (deniedBy) return { decision: 'deny', reason: 'explicit-deny', matchedRule: deniedBy };
  const allowedBy = matchingRule(policy.allow, toolName);
  if (allowedBy) return { decision: 'allow', reason: 'explicit-allow', matchedRule: allowedBy };
  return { decision: policy.default, reason: `default-${policy.default}`, matchedRule: null };
}
