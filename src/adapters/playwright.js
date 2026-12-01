import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { makeVerificationStep } from './step.js';

const PLAYWRIGHT_CONFIG_FILES = Object.freeze([
  'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs',
  'playwright.config.ts', 'playwright.config.mts', 'playwright.config.cts',
]);

function hasRegularPlaywrightConfig(projectRoot) {
  for (const name of PLAYWRIGHT_CONFIG_FILES) {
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

function declaresPlaywrightTest(manifest) {
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const dependencies = manifest?.[section];
    if (dependencies && typeof dependencies === 'object' && !Array.isArray(dependencies)
      && typeof dependencies['@playwright/test'] === 'string'
      && dependencies['@playwright/test'].trim()) {
      return true;
    }
  }
  return false;
}

export function hasPlaywrightConfiguration(projectRoot, manifest) {
  const root = path.resolve(projectRoot);
  return hasRegularPlaywrightConfig(root) || declaresPlaywrightTest(manifest);
}

export function createPlaywrightChecks(projectRoot, {
  manifest,
  platform = process.platform,
} = {}) {
  const root = path.resolve(projectRoot);
  if (!hasPlaywrightConfiguration(root, manifest)) return [];
  const executableName = platform === 'win32' ? 'playwright.cmd' : 'playwright';
  const localExecutable = path.join(root, 'node_modules', '.bin', executableName);
  const command = existsSync(localExecutable) ? localExecutable : executableName;
  return [
    makeVerificationStep('node', 'playwright', command, ['test'], {
      shell: platform === 'win32',
      timeoutMs: 300_000,
    }),
  ];
}
