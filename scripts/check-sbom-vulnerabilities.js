import {
  constants,
  closeSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { openNoFollowSync } from '../src/safe-fs.js';
import { fileURLToPath } from 'node:url';

const MAX_SBOM_BYTES = 50 * 1024 * 1024;
const MAX_AUDIT_BYTES = 25 * 1024 * 1024;
const MAX_REPORT_BYTES = 2 * 1024 * 1024;
const SEVERITIES = Object.freeze(['info', 'low', 'moderate', 'high', 'critical']);
const SEVERITY_RANK = Object.freeze({
  info: 0,
  low: 1,
  moderate: 2,
  high: 3,
  critical: 4,
});
const SAFE_PACKAGE_NAME = /^(?:@[^/]+\/)?[^/]+$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readBoundedJson(filePath, maximumBytes, label) {
  const resolved = path.resolve(filePath);
  const descriptor = openNoFollowSync(resolved, { label, flags: constants.O_RDONLY, symlinkMessage: label + ' must be a regular file, not a symlink.' });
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

function safeString(value, maximum = 512) {
  return typeof value === 'string' && value.length <= maximum ? value : '';
}

function normalizeAdvisory(via) {
  if (typeof via === 'string') {
    return { dependency: safeString(via, 214) };
  }
  if (!isRecord(via)) return null;
  const advisory = {};
  if (Number.isSafeInteger(via.source) && via.source >= 0) advisory.source = via.source;
  if (typeof via.name === 'string') advisory.name = safeString(via.name, 214);
  if (typeof via.title === 'string') advisory.title = safeString(via.title, 300);
  if (typeof via.url === 'string' && /^https:\/\//i.test(via.url) && via.url.length <= 2048) {
    advisory.url = via.url;
  }
  if (typeof via.range === 'string') advisory.range = safeString(via.range, 256);
  return Object.keys(advisory).length ? advisory : null;
}

export function inspectSbomVulnerabilityGate(sbom, audit, {
  blockAt = 'high',
  generatedAt = new Date().toISOString(),
} = {}) {
  if (!['high', 'critical'].includes(blockAt)) {
    throw new RangeError('blockAt must be either high or critical.');
  }
  const errors = [];
  const packageNames = new Set();
  const sbomInfo = {
    name: '',
    spdxVersion: '',
    packageCount: 0,
    packages: [],
  };

  if (!isRecord(sbom)) {
    errors.push('SPDX SBOM must be a JSON object.');
  } else {
    sbomInfo.name = safeString(sbom.name, 512);
    sbomInfo.spdxVersion = safeString(sbom.spdxVersion, 32);
    if (!/^SPDX-2\./.test(sbomInfo.spdxVersion)) {
      errors.push('SBOM must be a valid SPDX 2.x JSON document.');
    }
    if (!sbomInfo.name) errors.push('SPDX SBOM must include a document name.');
    if (!Array.isArray(sbom.packages) || sbom.packages.length === 0) {
      errors.push('SPDX SBOM must describe at least one package.');
    } else {
      sbomInfo.packageCount = sbom.packages.length;
      for (const entry of sbom.packages) {
        if (!isRecord(entry) || typeof entry.name !== 'string'
          || !SAFE_PACKAGE_NAME.test(entry.name) || entry.name.length > 214) {
          errors.push('SPDX SBOM contains a package with an invalid or missing name.');
          continue;
        }
        packageNames.add(entry.name);
        if (!sbomInfo.packages.includes(entry.name)) sbomInfo.packages.push(entry.name);
      }
    }
  }

  const auditInfo = {
    reportVersion: null,
    total: 0,
    counts: Object.fromEntries(SEVERITIES.map((severity) => [severity, 0])),
  };
  const findings = [];
  const blockers = [];
  if (!isRecord(audit)) {
    errors.push('npm audit report must be a JSON object.');
  } else {
    if (!Number.isSafeInteger(audit.auditReportVersion)
      || ![2, 3].includes(audit.auditReportVersion)) {
      errors.push('npm audit reportVersion must be 2 or 3.');
    } else {
      auditInfo.reportVersion = audit.auditReportVersion;
    }
    const summary = audit.metadata?.vulnerabilities;
    if (!isRecord(summary)) {
      errors.push('npm audit report is missing metadata.vulnerabilities.');
    } else {
      for (const severity of SEVERITIES) {
        const count = summary[severity];
        if (!Number.isSafeInteger(count) || count < 0) {
          errors.push('npm audit summary has an invalid ' + severity + ' count.');
        } else {
          auditInfo.counts[severity] = count;
        }
      }
      if (!Number.isSafeInteger(summary.total) || summary.total < 0) {
        errors.push('npm audit summary has an invalid total count.');
      } else {
        auditInfo.total = summary.total;
      }
    }

    const vulnerabilities = audit.vulnerabilities;
    if (!isRecord(vulnerabilities)) {
      errors.push('npm audit report is missing its vulnerabilities object.');
    } else {
      const observedCounts = Object.fromEntries(SEVERITIES.map((severity) => [severity, 0]));
      for (const [packageName, item] of Object.entries(vulnerabilities)) {
        if (!SAFE_PACKAGE_NAME.test(packageName) || packageName.length > 214 || !isRecord(item)) {
          errors.push('npm audit contains an invalid vulnerability entry.');
          continue;
        }
        const severity = item.severity;
        if (!Object.hasOwn(SEVERITY_RANK, severity)) {
          errors.push('npm audit entry for ' + packageName + ' has an unknown severity.');
          continue;
        }
        observedCounts[severity] += 1;
        if (!packageNames.has(packageName)) {
          errors.push('Vulnerable package ' + packageName + ' is missing from the SPDX SBOM.');
        }
        const via = Array.isArray(item.via) ? item.via : [];
        const advisories = via.map(normalizeAdvisory).filter(Boolean).slice(0, 100);
        const finding = {
          package: packageName,
          severity,
          isDirect: item.isDirect === true,
          range: safeString(item.range, 256),
          nodes: Array.isArray(item.nodes)
            ? item.nodes.filter((node) => typeof node === 'string' && node.length <= 1024).slice(0, 100)
            : [],
          advisories,
          blocked: SEVERITY_RANK[severity] >= SEVERITY_RANK[blockAt],
        };
        findings.push(finding);
        if (finding.blocked) blockers.push(finding);
      }
      for (const severity of SEVERITIES) {
        if (auditInfo.counts[severity] !== observedCounts[severity]) {
          errors.push('npm audit ' + severity + ' summary count does not match its vulnerability entries.');
        }
      }
      if (auditInfo.total !== Object.keys(vulnerabilities).length) {
        errors.push('npm audit total summary count does not match its vulnerability entries.');
      }
    }
  }

  findings.sort((left, right) => (
    SEVERITY_RANK[right.severity] - SEVERITY_RANK[left.severity]
    || left.package.localeCompare(right.package)
  ));
  const status = errors.length ? 'invalid' : blockers.length ? 'blocked' : 'passed';
  return {
    schemaVersion: 1,
    gate: 'forge.spdx-vulnerability-gate',
    generatedAt,
    status,
    passed: status === 'passed',
    policy: {
      source: 'npm-audit',
      blockAt,
      blockedSeverities: SEVERITIES.filter((severity) => (
        SEVERITY_RANK[severity] >= SEVERITY_RANK[blockAt]
      )),
    },
    sbom: sbomInfo,
    audit: auditInfo,
    summary: {
      totalFindings: findings.length,
      blockedFindings: blockers.length,
      errors: errors.length,
    },
    findings,
    errors,
  };
}

function parseArguments(argv) {
  const options = {};
  const allowed = new Set(['--sbom', '--audit', '--report', '--block-at']);
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!allowed.has(flag)) throw new Error('Unknown option: ' + flag);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + flag + '.');
    const key = flag.slice(2).replaceAll('-', '');
    if (Object.hasOwn(options, key)) throw new Error('Duplicate option: ' + flag);
    options[key] = value;
    index += 1;
  }
  for (const key of ['sbom', 'audit', 'report']) {
    if (typeof options[key] !== 'string' || !options[key].trim()) {
      throw new Error('Required option --' + key + ' is missing.');
    }
  }
  options.blockAt = options.blockat || 'high';
  return options;
}

function writeReportExclusive(reportPath, report) {
  const resolved = path.resolve(reportPath);
  const content = JSON.stringify(report, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > MAX_REPORT_BYTES) {
    throw new Error('Vulnerability gate report exceeds the size limit.');
  }
  const descriptor = openSync(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    writeFileSync(descriptor, content);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}
function run() {
  let options;
  let report;
  try {
    options = parseArguments(process.argv.slice(2));
    const sbomPath = path.resolve(options.sbom);
    const auditPath = path.resolve(options.audit);
    if (sbomPath === auditPath || sbomPath === path.resolve(options.report)
      || auditPath === path.resolve(options.report)) {
      throw new Error('SBOM, audit report and gate report must use different paths.');
    }
    const sbom = readBoundedJson(sbomPath, MAX_SBOM_BYTES, 'SPDX SBOM');
    const audit = readBoundedJson(auditPath, MAX_AUDIT_BYTES, 'npm audit report');
    report = inspectSbomVulnerabilityGate(sbom, audit, { blockAt: options.blockAt });
    writeReportExclusive(options.report, report);
    process.stdout.write(
      'FORGE SPDX vulnerability gate ' + report.status.toUpperCase()
      + ' · ' + report.summary.blockedFindings + ' blocked / '
      + report.summary.totalFindings + ' finding(s) · report ' + path.resolve(options.report) + '\n'
    );
    if (report.errors.length) process.stderr.write(report.errors.join('\n') + '\n');
    if (!report.passed) process.exitCode = 1;
  } catch (cause) {
    process.stderr.write('FORGE SPDX vulnerability gate: '
      + (cause instanceof Error ? cause.message : String(cause)) + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
