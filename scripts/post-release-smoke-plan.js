import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPostReleaseSmokePlan } from '../src/release-smoke.js';

function parse(argv) {
  const values = {};
  const allowed = new Set(['--directory', '--repository', '--tag', '--apt-enabled', '--json']);
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!allowed.has(flag)) throw new Error('Unknown option: ' + flag);
    if (flag === '--json' || flag === '--apt-enabled') {
      if (Object.hasOwn(values, flag)) throw new Error('Duplicate option: ' + flag);
      values[flag] = true;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--') || Object.hasOwn(values, flag)) {
      throw new Error('Missing or duplicate value for ' + flag + '.');
    }
    values[flag] = value;
    index += 1;
  }
  for (const key of ['--directory', '--repository', '--tag']) {
    if (typeof values[key] !== 'string') throw new Error('Required option ' + key + ' is missing.');
  }
  return values;
}

export function main(argv = process.argv.slice(2), io = process) {
  try {
    const options = parse(argv);
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const directory = path.resolve(options['--directory']);
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('Downloaded release directory must be a real directory.');
    }
    const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const plan = createPostReleaseSmokePlan({
      manifest,
      repository: options['--repository'],
      tag: options['--tag'],
      artifactNames: readdirSync(directory),
      aptEnabled: options['--apt-enabled'] === true,
    });
    if (options['--json']) io.stdout.write(JSON.stringify(plan, null, 2) + '\n');
    else {
      io.stdout.write('FORGE post-release smoke plan · ' + plan.version + ' · ' + plan.totalSteps + ' steps\n');
      for (const item of plan.steps) {
        io.stdout.write('  ' + (item.required ? 'REQUIRED' : 'OPTIONAL') + '  '
          + item.id + ' · ' + item.title + '\n');
        io.stdout.write('           ' + item.command + ' ' + item.args.join(' ') + '\n');
      }
      io.stdout.write('\nPlan only. No commands were executed and no release was published.\n');
    }
    return 0;
  } catch (cause) {
    io.stderr.write('FORGE post-release smoke plan: ' + (cause instanceof Error ? cause.message : String(cause)) + '\n');
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
