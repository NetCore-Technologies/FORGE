import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_SBOM_BYTES = 50 * 1024 * 1024;
const MAX_POLICY_BYTES = 128 * 1024;
const MAX_REPORT_BYTES = 4 * 1024 * 1024;
const MAX_PACKAGES = 10_000;
const LICENSE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9.+:-]{0,127}$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readBoundedJson(filePath, maximumBytes, label) {
  const resolved = path.resolve(filePath);
  const descriptor = openSync(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(resolved);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size <= 0 || opened.size > maximumBytes) {
      throw new Error(label + ' must be a bounded regular non-symlink file.');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
      throw new Error(label + ' changed during inspection or exceeded its size limit.');
    }
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    closeSync(descriptor);
  }
}

function normalizeIdentifierList(value, label, { optional = false } = {}) {
  if (value === undefined && optional) return [];
  if (!Array.isArray(value) || value.length > 250) {
    throw new TypeError(label + ' must be an array containing at most 250 SPDX identifiers.');
  }
  const normalized = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== 'string' || !LICENSE_TOKEN.test(entry)) {
      throw new TypeError(label + ' contains an invalid SPDX identifier.');
    }
    if (seen.has(entry)) throw new TypeError(label + ' contains a duplicate SPDX identifier: ' + entry + '.');
    seen.add(entry);
    normalized.push(entry);
  }
  return normalized;
}

export function normalizeLicensePolicy(policy) {
  if (!isRecord(policy) || policy.schemaVersion !== 1) {
    throw new TypeError('License policy must be a version 1 JSON object.');
  }
  const allowed = new Set(['schemaVersion', 'description', 'allow', 'deny', 'allowExceptions', 'requireDeclaredLicense']);
  const unexpected = Object.keys(policy).filter((key) => !allowed.has(key));
  if (unexpected.length) throw new TypeError('Unsupported license policy field(s): ' + unexpected.join(', '));
  const allow = normalizeIdentifierList(policy.allow, 'policy.allow');
  const deny = normalizeIdentifierList(policy.deny, 'policy.deny', { optional: true });
  const allowExceptions = normalizeIdentifierList(policy.allowExceptions, 'policy.allowExceptions', { optional: true });
  const conflicts = allow.filter((item) => deny.includes(item));
  if (conflicts.length) throw new Error('License policy cannot both allow and deny: ' + conflicts.join(', ') + '.');
  if (policy.requireDeclaredLicense !== undefined && typeof policy.requireDeclaredLicense !== 'boolean') {
    throw new TypeError('policy.requireDeclaredLicense must be a boolean.');
  }
  return {
    schemaVersion: 1,
    description: typeof policy.description === 'string' ? policy.description.slice(0, 500) : '',
    allow,
    deny,
    allowExceptions,
    requireDeclaredLicense: policy.requireDeclaredLicense !== false,
  };
}

function tokenize(expression) {
  if (typeof expression !== 'string' || expression.length < 1 || expression.length > 2048) {
    throw new TypeError('SPDX license expression must contain 1–2048 characters.');
  }
  const tokens = [];
  let offset = 0;
  while (offset < expression.length) {
    const whitespace = expression.slice(offset).match(/^\s*/)?.[0] || '';
    offset += whitespace.length;
    if (offset >= expression.length) break;
    const symbol = expression[offset];
    if (symbol === '(' || symbol === ')') {
      tokens.push(symbol);
      offset += 1;
      continue;
    }
    const match = expression.slice(offset).match(
      /^(AND|OR|WITH)(?=\s|$|\(|\))|^([A-Za-z0-9][A-Za-z0-9.+:-]{0,127})(?=\s|$|\(|\))/i,
    );
    if (!match) throw new Error('Invalid SPDX license expression near character ' + offset + '.');
    const token = match[1] || match[2];
    tokens.push(match[1] ? token.toUpperCase() : token);
    offset += match[0].length;
    if (tokens.length > 512) throw new RangeError('SPDX license expression contains too many tokens.');
  }
  return tokens;
}

function parseLicenseExpression(expression) {
  const tokens = tokenize(expression);
  let cursor = 0;
  const peek = () => tokens[cursor];
  const take = () => tokens[cursor++];

  function primary() {
    if (takeIf('(')) {
      const node = disjunction();
      if (!takeIf(')')) throw new Error('SPDX license expression has an unmatched opening parenthesis.');
      return node;
    }
    const token = take();
    if (!token || ['AND', 'OR', 'WITH', ')'].includes(token)) {
      throw new Error('SPDX license expression is missing a license identifier.');
    }
    if (!LICENSE_TOKEN.test(token)) throw new Error('SPDX license expression contains an invalid identifier.');
    return { type: 'license', id: token };
  }

  function takeIf(expected) {
    if (peek() !== expected) return false;
    take();
    return true;
  }

  function withException() {
    const node = primary();
    if (!takeIf('WITH')) return node;
    if (node.type !== 'license') throw new Error('SPDX WITH exceptions may only follow a single license identifier.');
    const exception = take();
    if (!exception || ['AND', 'OR', 'WITH', ')', '('].includes(exception)
      || !LICENSE_TOKEN.test(exception)) {
      throw new Error('SPDX WITH expression is missing a valid exception identifier.');
    }
    return { type: 'with', license: node.id, exception };
  }

  function conjunction() {
    let node = withException();
    while (takeIf('AND')) node = { type: 'and', left: node, right: withException() };
    return node;
  }

  function disjunction() {
    let node = conjunction();
    while (takeIf('OR')) node = { type: 'or', left: node, right: conjunction() };
    return node;
  }

  const tree = disjunction();
  if (cursor !== tokens.length) throw new Error('SPDX license expression contains an unexpected token: ' + tokens[cursor] + '.');
  return tree;
}

function evaluateExpression(tree, policy) {
  if (tree.type === 'license') {
    if (policy.deny.includes(tree.id)) return { allowed: false, reason: 'explicitly denied', licenses: [tree.id] };
    if (policy.allow.includes(tree.id)) return { allowed: true, reason: 'explicitly allowed', licenses: [tree.id] };
    return { allowed: false, reason: 'not present in the allowlist', licenses: [tree.id] };
  }
  if (tree.type === 'with') {
    if (!policy.allowExceptions.includes(tree.exception)) {
      return {
        allowed: false,
        reason: 'exception ' + tree.exception + ' is not explicitly allowed',
        licenses: [tree.license],
        exceptions: [tree.exception],
      };
    }
    const base = evaluateExpression({ type: 'license', id: tree.license }, policy);
    return { ...base, reason: base.allowed ? 'license and exception explicitly allowed' : base.reason, exceptions: [tree.exception] };
  }
  const left = evaluateExpression(tree.left, policy);
  const right = evaluateExpression(tree.right, policy);
  if (tree.type === 'and') {
    return {
      allowed: left.allowed && right.allowed,
      reason: left.allowed && right.allowed ? 'all AND terms are allowed' : 'one or more AND terms are not allowed',
      licenses: [...left.licenses, ...right.licenses],
      exceptions: [...(left.exceptions || []), ...(right.exceptions || [])],
    };
  }
  const accepted = left.allowed ? left : right.allowed ? right : null;
  return {
    allowed: Boolean(accepted),
    reason: accepted ? 'one OR option is explicitly allowed' : 'no OR option is allowed',
    licenses: [...left.licenses, ...right.licenses],
    exceptions: [...(left.exceptions || []), ...(right.exceptions || [])],
    selectedLicense: accepted?.licenses?.[0] || null,
  };
}

function packageLicense(entry, policy) {
  const declared = typeof entry.licenseDeclared === 'string' ? entry.licenseDeclared.trim() : '';
  const concluded = typeof entry.licenseConcluded === 'string' ? entry.licenseConcluded.trim() : '';
  const sentinel = new Set(['', 'NOASSERTION', 'NONE']);
  if (!sentinel.has(declared)) return { expression: declared, source: 'licenseDeclared' };
  if (!sentinel.has(concluded)) return { expression: concluded, source: 'licenseConcluded' };
  if (policy.requireDeclaredLicense) {
    return { expression: '', source: 'missing', error: 'Package has no declared or concluded SPDX license.' };
  }
  return { expression: '', source: 'missing', error: 'Undeclared package licenses are not supported by this policy.' };
}

export function inspectSbomLicensePolicy(sbom, policyInput, {
  generatedAt = new Date().toISOString(),
} = {}) {
  const policy = normalizeLicensePolicy(policyInput);
  const errors = [];
  const packages = [];
  if (!isRecord(sbom) || !/^SPDX-2\./.test(String(sbom.spdxVersion || ''))) {
    errors.push('SBOM must be an SPDX 2.x JSON document.');
  }
  if (!Array.isArray(sbom?.packages) || sbom.packages.length < 1 || sbom.packages.length > MAX_PACKAGES) {
    errors.push('SPDX SBOM must contain between 1 and ' + MAX_PACKAGES + ' packages.');
  } else {
    for (const [index, entry] of sbom.packages.entries()) {
      if (!isRecord(entry) || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 214) {
        errors.push('SPDX SBOM package ' + index + ' has an invalid name.');
        continue;
      }
      const selected = packageLicense(entry, policy);
      if (selected.error) {
        packages.push({
          name: entry.name,
          version: typeof entry.versionInfo === 'string' ? entry.versionInfo.slice(0, 128) : null,
          source: selected.source,
          expression: null,
          allowed: false,
          reason: selected.error,
          licenses: [],
        });
        continue;
      }
      try {
        const expression = parseLicenseExpression(selected.expression);
        const verdict = evaluateExpression(expression, policy);
        packages.push({
          name: entry.name,
          version: typeof entry.versionInfo === 'string' ? entry.versionInfo.slice(0, 128) : null,
          source: selected.source,
          expression: selected.expression,
          allowed: verdict.allowed,
          reason: verdict.reason,
          licenses: [...new Set(verdict.licenses)].sort(),
          ...(verdict.selectedLicense ? { selectedLicense: verdict.selectedLicense } : {}),
          ...(verdict.exceptions?.length ? { exceptions: verdict.exceptions } : {}),
        });
      } catch (cause) {
        packages.push({
          name: entry.name,
          version: typeof entry.versionInfo === 'string' ? entry.versionInfo.slice(0, 128) : null,
          source: selected.source,
          expression: selected.expression,
          allowed: false,
          reason: 'invalid SPDX expression: ' + (cause instanceof Error ? cause.message : String(cause)).slice(0, 240),
          licenses: [],
        });
      }
    }
  }
  const violations = packages.filter((item) => !item.allowed);
  const status = errors.length ? 'invalid' : violations.length ? 'blocked' : 'passed';
  return {
    schemaVersion: 1,
    gate: 'forge.spdx-license-policy',
    generatedAt,
    status,
    passed: status === 'passed',
    policy: {
      allow: policy.allow,
      deny: policy.deny,
      allowExceptions: policy.allowExceptions,
      requireDeclaredLicense: policy.requireDeclaredLicense,
    },
    summary: {
      packageCount: packages.length,
      allowedPackages: packages.filter((item) => item.allowed).length,
      blockedPackages: violations.length,
      errors: errors.length,
    },
    violations,
    packages,
    errors,
  };
}

function parseArguments(argv) {
  const options = {};
  const allowed = new Set(['--sbom', '--policy', '--report']);
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!allowed.has(flag)) throw new Error('Unknown option: ' + flag);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + flag + '.');
    const key = flag.slice(2);
    if (Object.hasOwn(options, key)) throw new Error('Duplicate option: ' + flag);
    options[key] = value;
    index += 1;
  }
  for (const key of ['sbom', 'policy', 'report']) {
    if (typeof options[key] !== 'string' || !options[key].trim()) {
      throw new Error('Required option --' + key + ' is missing.');
    }
  }
  return options;
}

function writeReportExclusive(reportPath, report) {
  const resolved = path.resolve(reportPath);
  const content = JSON.stringify(report, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > MAX_REPORT_BYTES) throw new Error('License gate report exceeds the size limit.');
  const descriptor = openSync(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    writeFileSync(descriptor, content);
  } finally {
    closeSync(descriptor);
  }
}

function run() {
  try {
    const options = parseArguments(process.argv.slice(2));
    const paths = [path.resolve(options.sbom), path.resolve(options.policy), path.resolve(options.report)];
    if (new Set(paths).size !== paths.length) throw new Error('SBOM, policy and report must use different paths.');
    const sbom = readBoundedJson(paths[0], MAX_SBOM_BYTES, 'SPDX SBOM');
    const policy = readBoundedJson(paths[1], MAX_POLICY_BYTES, 'License policy');
    const report = inspectSbomLicensePolicy(sbom, policy);
    writeReportExclusive(paths[2], report);
    process.stdout.write('FORGE SPDX license gate ' + report.status.toUpperCase()
      + ' · ' + report.summary.allowedPackages + '/' + report.summary.packageCount
      + ' packages allowed · report ' + paths[2] + '\n');
    if (report.errors.length) process.stderr.write(report.errors.join('\n') + '\n');
    if (!report.passed) process.exitCode = 1;
  } catch (cause) {
    process.stderr.write('FORGE SPDX license gate: ' + (cause instanceof Error ? cause.message : String(cause)) + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
