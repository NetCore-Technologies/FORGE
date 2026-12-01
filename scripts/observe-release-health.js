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
import { observeReleaseHealth } from '../src/release-health.js';

const MAX_CONFIG_BYTES = 128 * 1024;
const MAX_REPORT_BYTES = 8 * 1024 * 1024;

function readConfig(file) {
  const resolved = path.resolve(file);
  const descriptor = openSync(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(resolved);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size <= 0 || opened.size > MAX_CONFIG_BYTES) {
      throw new Error('Release health configuration must be a bounded regular file, not a symlink.');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
      throw new Error('Release health configuration changed during inspection.');
    }
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    closeSync(descriptor);
  }
}

function parseArguments(argv) {
  const options = {};
  const allowed = new Set(['--config', '--report']);
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!allowed.has(flag)) throw new Error('Unknown option: ' + flag);
    const value = argv[index + 1];
    if (!value || value.startsWith('--') || Object.hasOwn(options, flag)) {
      throw new Error('Missing or duplicate value for ' + flag + '.');
    }
    options[flag] = value;
    index += 1;
  }
  if (!options['--config'] || !options['--report']) {
    throw new Error('Usage: node scripts/observe-release-health.js --config FILE --report FILE');
  }
  return options;
}

function writeReport(file, report) {
  const resolved = path.resolve(file);
  const payload = JSON.stringify(report, null, 2) + '\n';
  if (Buffer.byteLength(payload, 'utf8') > MAX_REPORT_BYTES) throw new Error('Release health report exceeds the 8 MiB limit.');
  const descriptor = openSync(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try { writeFileSync(descriptor, payload); } finally { closeSync(descriptor); }
}

export async function main(argv = process.argv.slice(2), io = process) {
  try {
    const options = parseArguments(argv);
    const reportPath = path.resolve(options['--report']);
    if (reportPath === path.resolve(options['--config'])) {
      throw new Error('Health report and configuration must use different paths.');
    }
    const config = readConfig(options['--config']);
    const report = await observeReleaseHealth({ config });
    writeReport(reportPath, report);
    io.stdout.write('FORGE release health observation ' + report.status.toUpperCase()
      + ' · ' + report.totalSamples + ' sample(s) · report ' + reportPath + '\n');
    return report.passed ? 0 : 1;
  } catch (cause) {
    io.stderr.write('FORGE release health observer: ' + (cause instanceof Error ? cause.message : String(cause)) + '\n');
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; });
}
