import { pathToFileURL } from 'node:url';
import { checkAptRepositoryStatus } from '../src/apt-status.js';

export async function main(argv = process.argv.slice(2), io = process) {
  try {
    if (argv.length !== 1 || !['--expect-active', '--expect-disabled'].includes(argv[0])) {
      throw new Error('Usage: node scripts/check-apt-status.js <--expect-active|--expect-disabled>');
    }
    const expectedState = argv[0] === '--expect-active' ? 'active' : 'disabled';
    const report = await checkAptRepositoryStatus({ expectedState });
    io.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return report.ok ? 0 : 1;
  } catch (cause) {
    io.stderr.write('FORGE APT status check: ' + (cause instanceof Error ? cause.message : String(cause)) + '\n');
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => { process.exitCode = code; });
}
