import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLockfileIntegrity } from '../src/lockfile-integrity.js';

function run() {
  const report = checkLockfileIntegrity(process.cwd());
  if (!report.ok) {
    process.stderr.write(report.errors.join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    'Lockfile integrity preflight passed: ' + report.path + ' v3 · '
    + report.packageCount + ' package(s) · ' + report.dependencyCount + ' dependency edge(s).\n'
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write('Lockfile integrity preflight failed: '
      + (cause instanceof Error ? cause.message : String(cause)) + '\n');
    process.exitCode = 1;
  }
}
