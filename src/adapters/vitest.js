import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { makeVerificationStep } from './step.js';

const VITEST_CONFIG_FILES = Object.freeze([
  'vitest.config.js', 'vitest.config.mjs', 'vitest.config.cjs',
  'vitest.config.ts', 'vitest.config.mts', 'vitest.config.cts',
  'vitest.workspace.js', 'vitest.workspace.mjs', 'vitest.workspace.cjs',
  'vitest.workspace.ts', 'vitest.workspace.mts', 'vitest.workspace.cts',
]);

function hasRegularConfig(projectRoot) {
  for (const name of VITEST_CONFIG_FILES) {
    try {
      const info = lstatSync(path.join(projectRoot, name));
      if (info.isFile() && !info.isSymbolicLink()) return true;
    } catch (cause) {
      if (cause?.code === 'ENOENT' || cause?.code === 'EACCES' || cause?.code === 'EPERM') continue;
      throw cause;
    }
  }
  return false;
}

function declaresVitest(manifest) {
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const dependencies = manifest?.[section];
    if (dependencies && typeof dependencies === 'object' && !Array.isArray(dependencies)
      && typeof dependencies.vitest === 'string' && dependencies.vitest.trim()) {
      return true;
    }
  }
  return false;
}

export function hasVitestConfiguration(projectRoot, manifest) {
  return hasRegularConfig(path.resolve(projectRoot)) || declaresVitest(manifest);
}

export function createVitestChecks(projectRoot, {
  manifest,
  platform = process.platform,
} = {}) {
  const root = path.resolve(projectRoot);
  if (!manifest || !hasVitestConfiguration(root, manifest)) return [];
  const executableName = platform === 'win32' ? 'vitest.cmd' : 'vitest';
  const localExecutable = path.join(root, 'node_modules', '.bin', executableName);
  const command = existsSync(localExecutable) ? localExecutable : executableName;
  return [
    makeVerificationStep('node', 'vitest', command, ['run'], {
      shell: platform === 'win32',
      timeoutMs: 240_000,
    }),
  ];
}
