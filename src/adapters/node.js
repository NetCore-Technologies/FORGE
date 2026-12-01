import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { makeVerificationStep } from './step.js';
import { createVitestChecks } from './vitest.js';
import { createJestChecks } from './jest.js';
import { createPlaywrightChecks } from './playwright.js';
import { createCypressChecks } from './cypress.js';

const NODE_TEST_EXTENSIONS = new Set(['.js', '.cjs', '.mjs']);
const IGNORED_DIRECTORIES = new Set([
  '.git', '.forge', '.next', '.turbo', '.cache', 'node_modules',
  'coverage', 'dist', 'build', 'target', 'vendor',
]);
const ESLINT_CONFIG_FILES = Object.freeze([
  'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs',
  'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts',
  '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json',
  '.eslintrc.yaml', '.eslintrc.yml',
]);
const BIOME_CONFIG_FILES = Object.freeze(['biome.json', 'biome.jsonc']);
const PRETTIER_CONFIG_FILES = Object.freeze([
  'prettier.config.js', 'prettier.config.mjs', 'prettier.config.cjs',
  'prettier.config.ts', 'prettier.config.mts', 'prettier.config.cts',
  '.prettierrc', '.prettierrc.json', '.prettierrc.json5',
  '.prettierrc.yaml', '.prettierrc.yml', '.prettierrc.js',
  '.prettierrc.mjs', '.prettierrc.cjs', '.prettierrc.toml',
]);
const MAX_DISCOVERY_ENTRIES = 20_000;
const MAX_TEST_FILES = 200;

function isNodeTestFile(filename, relativeDirectory) {
  const extension = path.extname(filename).toLowerCase();
  if (!NODE_TEST_EXTENSIONS.has(extension)) return false;
  const stem = filename.slice(0, -extension.length);
  if (/^(?:test|test[-_.].*|.*[.-]test|.*[.-]spec|.*_test)$/i.test(stem)) return true;
  const segments = relativeDirectory.split(path.sep).filter(Boolean).map((part) => part.toLowerCase());
  return segments.some((part) => part === 'test' || part === 'tests');
}

export function discoverNodeTestFiles(projectRoot) {
  const root = path.resolve(projectRoot);
  const pending = [{ directory: root, depth: 0 }];
  const discovered = [];
  let inspectedEntries = 0;

  while (pending.length) {
    const current = pending.pop();
    let entries;
    try {
      entries = readdirSync(current.directory, { withFileTypes: true });
    } catch (cause) {
      if (cause?.code === 'ENOENT' || cause?.code === 'EACCES' || cause?.code === 'EPERM') continue;
      throw cause;
    }
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      inspectedEntries += 1;
      if (inspectedEntries > MAX_DISCOVERY_ENTRIES) {
        throw new RangeError('Node.js test discovery exceeded the 20,000-entry scan limit.');
      }
      if (entry.isDirectory()) {
        if (current.depth < 8 && !IGNORED_DIRECTORIES.has(entry.name.toLowerCase())) {
          pending.push({ directory: path.join(current.directory, entry.name), depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const relativeDirectory = path.relative(root, current.directory);
      if (!isNodeTestFile(entry.name, relativeDirectory)) continue;
      const relativeFile = path.relative(root, path.join(current.directory, entry.name));
      discovered.push(relativeFile);
      if (discovered.length > MAX_TEST_FILES) {
        throw new RangeError('Node.js test discovery found more than 200 test files; narrow the project test layout.');
      }
    }
  }
  return discovered.sort();
}

function isRegularConfigFile(projectRoot, name) {
  try {
    const info = lstatSync(path.join(projectRoot, name));
    return info.isFile() && !info.isSymbolicLink();
  } catch (cause) {
    if (cause?.code === 'ENOENT' || cause?.code === 'EACCES' || cause?.code === 'EPERM') return false;
    throw cause;
  }
}

export function hasEslintConfiguration(projectRoot, manifest) {
  const root = path.resolve(projectRoot);
  if (ESLINT_CONFIG_FILES.some((name) => isRegularConfigFile(root, name))) return true;
  return Boolean(manifest?.eslintConfig
    && typeof manifest.eslintConfig === 'object'
    && !Array.isArray(manifest.eslintConfig));
}

export function hasPrettierConfiguration(projectRoot, manifest) {
  const root = path.resolve(projectRoot);
  if (PRETTIER_CONFIG_FILES.some((name) => isRegularConfigFile(root, name))) return true;
  return Boolean(manifest?.prettier
    && typeof manifest.prettier === 'object'
    && !Array.isArray(manifest.prettier));
}

export function hasBiomeConfiguration(projectRoot) {
  const root = path.resolve(projectRoot);
  return BIOME_CONFIG_FILES.some((name) => isRegularConfigFile(root, name));
}

export function createNodeChecks(projectRoot, {
  runtime = process.execPath,
  platform = process.platform,
} = {}) {
  const root = path.resolve(projectRoot);
  const packagePath = path.join(root, 'package.json');
  let manifest = null;
  if (existsSync(packagePath)) {
    try {
      manifest = JSON.parse(readFileSync(packagePath, 'utf8'));
    } catch (cause) {
      throw new Error('package.json is not valid JSON (' + cause.message + ')');
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new Error('package.json must contain a JSON object.');
    }
  }

  const steps = [];
  const testScript = manifest?.scripts?.test;
  const frameworkChecks = typeof testScript === 'string' && testScript.trim()
    ? []
    : [
      ...createVitestChecks(root, { manifest, platform }),
      ...createJestChecks(root, { manifest, platform }),
      ...createPlaywrightChecks(root, { manifest, platform }),
      ...createCypressChecks(root, { manifest, platform }),
    ];
  if (frameworkChecks.length) {
    steps.push(...frameworkChecks);
  } else if (typeof testScript !== 'string' || !testScript.trim()) {
    const testFiles = discoverNodeTestFiles(root);
    if (testFiles.length) {
      steps.push(makeVerificationStep('node', 'test', runtime, ['--test', ...testFiles], {
        timeoutMs: 180_000,
      }));
    }
  }

  if (hasEslintConfiguration(root, manifest)) {
    const executableName = platform === 'win32' ? 'eslint.cmd' : 'eslint';
    const localExecutable = path.join(root, 'node_modules', '.bin', executableName);
    const command = existsSync(localExecutable) ? localExecutable : executableName;
    steps.push(makeVerificationStep('node', 'eslint', command, ['--max-warnings', '0', '.'], {
      shell: platform === 'win32',
      timeoutMs: 180_000,
    }));
  }

  if (hasPrettierConfiguration(root, manifest)) {
    const executableName = platform === 'win32' ? 'prettier.cmd' : 'prettier';
    const localExecutable = path.join(root, 'node_modules', '.bin', executableName);
    const command = existsSync(localExecutable) ? localExecutable : executableName;
    steps.push(makeVerificationStep('node', 'prettier', command, ['--check', '.'], {
      shell: platform === 'win32',
      timeoutMs: 180_000,
    }));
  }

  if (hasBiomeConfiguration(root)) {
    const executableName = platform === 'win32' ? 'biome.cmd' : 'biome';
    const localExecutable = path.join(root, 'node_modules', '.bin', executableName);
    const command = existsSync(localExecutable) ? localExecutable : executableName;
    steps.push(makeVerificationStep('node', 'biome', command, ['check', '.'], {
      shell: platform === 'win32',
      timeoutMs: 180_000,
    }));
  }

  return steps;
}
