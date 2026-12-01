import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const MAX_DEPTH = 4;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_RESULTS = 2000;

function fail(message) {
  process.stderr.write(message + '\n');
  process.exitCode = 1;
}

function sarifFiles(directory, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error('SARIF output directory exceeds the supported nesting depth.');
  const info = lstatSync(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('SARIF output must be a real directory, not a symbolic link.');
  }
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    const entryInfo = lstatSync(fullPath);
    if (entryInfo.isSymbolicLink()) continue;
    if (entryInfo.isDirectory()) {
      files.push(...sarifFiles(fullPath, depth + 1));
    } else if (entryInfo.isFile() && entry.name.toLowerCase().endsWith('.sarif')) {
      if (entryInfo.size > MAX_FILE_BYTES) {
        throw new Error('SARIF file exceeds the 16 MiB safety limit: ' + entry.name);
      }
      files.push(fullPath);
    }
  }
  return files;
}

function physicalLocation(location) {
  const physical = location?.physicalLocation;
  const artifact = physical?.artifactLocation;
  const region = physical?.region;
  return {
    uri: typeof artifact?.uri === 'string' ? artifact.uri : null,
    startLine: Number.isSafeInteger(region?.startLine) ? region.startLine : null,
    startColumn: Number.isSafeInteger(region?.startColumn) ? region.startColumn : null,
    endLine: Number.isSafeInteger(region?.endLine) ? region.endLine : null,
  };
}

function flowLocations(result) {
  const flows = [];
  for (const codeFlow of result.codeFlows || []) {
    for (const threadFlow of codeFlow.threadFlows || []) {
      const locations = (threadFlow.locations || []).map((item) => ({
        ...physicalLocation(item.location),
        message: item.location?.message?.text || null,
      }));
      if (locations.length) flows.push(locations);
    }
  }
  return flows;
}

function severityScore(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return 0;
}

function collectResults(filename) {
  const document = JSON.parse(readFileSync(filename, 'utf8'));
  if (document.version !== '2.1.0' || !Array.isArray(document.runs)) {
    throw new Error('Unsupported or malformed SARIF document: ' + path.basename(filename));
  }
  const findings = [];
  for (const run of document.runs) {
    const rules = new Map(
      (run.tool?.driver?.rules || []).map((rule) => [rule.id, rule]),
    );
    for (const result of run.results || []) {
      const rule = rules.get(result.ruleId) || {};
      const properties = { ...(rule.properties || {}), ...(result.properties || {}) };
      const securitySeverity = properties['security-severity'] ?? properties.securitySeverity ?? null;
      const locations = (result.locations || []).map(physicalLocation);
      findings.push({
        ruleId: result.ruleId || 'unknown',
        ruleName: rule.name || rule.shortDescription?.text || result.ruleId || 'Unknown CodeQL rule',
        level: result.level || rule.defaultConfiguration?.level || 'warning',
        securitySeverity,
        severityScore: severityScore(securitySeverity),
        message: (result.message?.text || result.message?.markdown || 'No message supplied by CodeQL.').slice(0, 4000),
        locations,
        codeFlows: flowLocations(result),
        partialFingerprints: result.partialFingerprints || {},
      });
    }
  }
  return findings;
}

const suppliedDirectory = process.argv[2];
if (!suppliedDirectory) {
  fail('Usage: node scripts/codeql-report.mjs <sarif-output-directory>');
} else {
  try {
    const directory = path.resolve(suppliedDirectory);
    const files = sarifFiles(directory).sort();
    if (!files.length) throw new Error('No SARIF files were produced by CodeQL.');
    const findings = files.flatMap(collectResults);
    findings.sort((left, right) => (
      right.severityScore - left.severityScore
      || left.ruleId.localeCompare(right.ruleId)
      || String(left.locations[0]?.uri || '').localeCompare(String(right.locations[0]?.uri || ''))
      || (left.locations[0]?.startLine || 0) - (right.locations[0]?.startLine || 0)
    ));
    const rules = [...new Set(findings.map((finding) => finding.ruleId))].sort();
    const output = {
      schemaVersion: 1,
      scannedAt: new Date().toISOString(),
      sarifFiles: files.map((file) => path.relative(directory, file).split(path.sep).join('/')),
      findingsCount: findings.length,
      uniqueRuleCount: rules.length,
      rules,
      findings: findings.slice(0, MAX_RESULTS),
      truncated: findings.length > MAX_RESULTS,
    };
    process.stdout.write(JSON.stringify(output, null, 2) + '\n');
    if (output.truncated) process.exitCode = 2;
  } catch (cause) {
    fail(cause instanceof Error ? cause.message : String(cause));
  }
}
