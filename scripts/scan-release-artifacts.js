import {
  constants,
  closeSync,
  openSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanReleaseArtifacts } from '../src/artifact-malware.js';

function parseArguments(argv) {
  const result = { directories: [], scanner: 'clamscan', timeoutMs: 600_000, report: null };
  const seen = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!['--directory', '--scanner', '--timeout-seconds', '--report'].includes(flag)) {
      throw new Error('Unknown option: ' + flag);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + flag + '.');
    if (flag !== '--directory' && seen.has(flag)) throw new Error('Duplicate option: ' + flag);
    seen.add(flag);
    if (flag === '--directory') result.directories.push(value);
    else if (flag === '--scanner') result.scanner = value;
    else if (flag === '--report') result.report = value;
    else {
      if (!/^[0-9]+$/.test(value)) throw new Error('--timeout-seconds must be a whole number.');
      const seconds = Number(value);
      if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 900) {
        throw new Error('--timeout-seconds must be between 1 and 900.');
      }
      result.timeoutMs = seconds * 1000;
    }
    index += 1;
  }
  if (!result.directories.length) throw new Error('At least one --directory is required.');
  if (!result.report) throw new Error('--report is required.');
  return result;
}

function writeReportExclusive(reportPath, report) {
  const resolved = path.resolve(reportPath);
  const content = JSON.stringify(report, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) throw new Error('Malware scan report exceeds the size limit.');
  const descriptor = openSync(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try { writeFileSync(descriptor, content); } finally { closeSync(descriptor); }
}

export function main(argv = process.argv.slice(2), { run } = {}) {
  try {
    const options = parseArguments(argv);
    const reportPath = path.resolve(options.report);
    if (options.directories.map((item) => path.resolve(item)).includes(reportPath)) {
      throw new Error('Malware scan report must be outside the directories being scanned.');
    }
    const report = scanReleaseArtifacts({
      directories: options.directories,
      scanner: options.scanner,
      timeoutMs: options.timeoutMs,
      ...(run ? { run } : {}),
    });
    writeReportExclusive(reportPath, report);
    process.stdout.write('FORGE artifact malware scan ' + report.status.toUpperCase()
      + ' · ' + report.files + ' file(s) · ' + report.bytes + ' byte(s) · report ' + reportPath + '\n');
    if (report.diagnostic) process.stderr.write(report.diagnostic + '\n');
    return report.passed ? 0 : 1;
  } catch (cause) {
    process.stderr.write('FORGE artifact malware scan: ' + (cause instanceof Error ? cause.message : String(cause)) + '\n');
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
