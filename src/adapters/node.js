import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { makeVerificationStep } from './step.js';

const NODE_TEST_EXTENSIONS = new Set(['.js', '.cjs', '.mjs']);
const IGNORED_DIRECTORIES = new Set([
  '.git', '.forge', '.next', '.turbo', '.cache', 'node_modules',
  'coverage', 'dist', 'build', 'target', 'vendor',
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

export function createNodeChecks(projectRoot, {
  runtime = process.execPath,
} = {}) {
  const packagePath = path.join(projectRoot, 'package.json');
  if (!existsSync(packagePath)) return [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(packagePath, 'utf8'));
  } catch (cause) {
    throw new Error('package.json is not valid JSON (' + cause.message + ')');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('package.json must contain a JSON object.');
  }
  const testScript = manifest.scripts?.test;
  if (typeof testScript === 'string' && testScript.trim()) return [];

  const testFiles = discoverNodeTestFiles(projectRoot);
  if (!testFiles.length) return [];
  return [
    makeVerificationStep('node', 'test', runtime, ['--test', ...testFiles], {
      timeoutMs: 180_000,
    }),
  ];
}
