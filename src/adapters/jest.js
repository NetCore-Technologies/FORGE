import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { makeVerificationStep } from './step.js';

const JEST_CONFIG_FILES = Object.freeze([
  'jest.config.js', 'jest.config.mjs', 'jest.config.cjs',
  'jest.config.ts', 'jest.config.mts', 'jest.config.cts',
  'jest.config.json',
]);

function hasRegularJestConfig(projectRoot) {
  for (const name of JEST_CONFIG_FILES) {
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

function declaresJest(manifest) {
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const dependencies = manifest?.[section];
    if (dependencies && typeof dependencies === 'object' && !Array.isArray(dependencies)
      && typeof dependencies.jest === 'string' && dependencies.jest.trim()) {
      return true;
    }
  }
  return false;
}

export function hasJestConfiguration(projectRoot, manifest) {
  const root = path.resolve(projectRoot);
  return hasRegularJestConfig(root)
    || Boolean(manifest?.jest && typeof manifest.jest === 'object' && !Array.isArray(manifest.jest))
    || declaresJest(manifest);
}

export function createJestChecks(projectRoot, {
  manifest,
  platform = process.platform,
} = {}) {
  const root = path.resolve(projectRoot);
  if (!hasJestConfiguration(root, manifest)) return [];
  const executableName = platform === 'win32' ? 'jest.cmd' : 'jest';
  const localExecutable = path.join(root, 'node_modules', '.bin', executableName);
  const command = existsSync(localExecutable) ? localExecutable : executableName;
  return [
    makeVerificationStep('node', 'jest', command, ['--runInBand'], {
      shell: platform === 'win32',
      timeoutMs: 240_000,
    }),
  ];
}
