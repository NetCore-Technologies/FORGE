import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { makeVerificationStep } from './step.js';

const CYPRESS_CONFIG_FILES = Object.freeze([
  'cypress.config.js', 'cypress.config.mjs', 'cypress.config.cjs',
  'cypress.config.ts', 'cypress.config.mts', 'cypress.config.cts',
]);

function hasRegularCypressConfig(projectRoot) {
  for (const name of CYPRESS_CONFIG_FILES) {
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

function declaresCypress(manifest) {
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const dependencies = manifest?.[section];
    if (dependencies && typeof dependencies === 'object' && !Array.isArray(dependencies)
      && typeof dependencies.cypress === 'string' && dependencies.cypress.trim()) {
      return true;
    }
  }
  return false;
}

export function hasCypressConfiguration(projectRoot, manifest) {
  return hasRegularCypressConfig(path.resolve(projectRoot)) || declaresCypress(manifest);
}

export function createCypressChecks(projectRoot, {
  manifest,
  platform = process.platform,
} = {}) {
  const root = path.resolve(projectRoot);
  if (!hasCypressConfiguration(root, manifest)) return [];
  const executableName = platform === 'win32' ? 'cypress.cmd' : 'cypress';
  const localExecutable = path.join(root, 'node_modules', '.bin', executableName);
  const command = existsSync(localExecutable) ? localExecutable : executableName;
  return [
    makeVerificationStep('node', 'cypress', command, ['run'], {
      shell: platform === 'win32',
      timeoutMs: 300_000,
    }),
  ];
}
