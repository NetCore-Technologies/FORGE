import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { listVerificationBackends } from './adapters/index.js';

const LANGUAGE_BY_EXTENSION = new Map([
  ['.js', ['javascript', 'JavaScript']], ['.jsx', ['javascript', 'JavaScript']],
  ['.mjs', ['javascript', 'JavaScript']], ['.cjs', ['javascript', 'JavaScript']],
  ['.ts', ['typescript', 'TypeScript']], ['.tsx', ['typescript', 'TypeScript']],
  ['.mts', ['typescript', 'TypeScript']], ['.cts', ['typescript', 'TypeScript']],
  ['.py', ['python', 'Python']], ['.pyw', ['python', 'Python']],
  ['.rs', ['rust', 'Rust']], ['.go', ['go', 'Go']], ['.java', ['java', 'Java']],
  ['.sh', ['shell', 'Shell']], ['.bash', ['shell', 'Shell']], ['.zsh', ['shell', 'Shell']],
  ['.ps1', ['powershell', 'PowerShell']], ['.psm1', ['powershell', 'PowerShell']],
  ['.bat', ['powershell', 'PowerShell']], ['.cmd', ['powershell', 'PowerShell']],
  ['.c', ['c', 'C']], ['.h', ['c', 'C']],
  ['.cc', ['cpp', 'C++']], ['.cpp', ['cpp', 'C++']], ['.cxx', ['cpp', 'C++']],
  ['.hpp', ['cpp', 'C++']], ['.hh', ['cpp', 'C++']],
  ['.rb', ['ruby', 'Ruby']], ['.php', ['php', 'PHP']],
  ['.swift', ['swift', 'Swift']], ['.kt', ['kotlin', 'Kotlin']], ['.kts', ['kotlin', 'Kotlin']],
  ['.cs', ['csharp', 'C#']], ['.scala', ['scala', 'Scala']],
]);

const IGNORED_DIRECTORIES = new Set([
  '.git', '.forge', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache',
  '.ruff_cache', 'node_modules', 'vendor', 'site-packages', 'dist', 'build',
  'coverage', 'target', '.next', '.cache', 'out', 'bin', 'obj',
]);
const REQUIRED_LANGUAGE_ROWS = [
  ['python', 'Python'],
  ['rust', 'Rust'],
];
const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 20000,
  maxDepth: 8,
  maxFileBytes: 4 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
});

function boundedLimit(value, fallback, name, maximum) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(name + ' must be an integer from 1 to ' + maximum + '.');
  }
  return value;
}

export function scanProjectLanguages(projectRoot, options = {}) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
    throw new TypeError('projectRoot must be a non-empty path.');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('Language scan options must be an object.');
  }
  const root = path.resolve(projectRoot);
  const rootInfo = lstatSync(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error('Language scan root must be a real directory.');
  }

  const limits = {
    maxEntries: boundedLimit(options.maxEntries, DEFAULT_LIMITS.maxEntries, 'maxEntries', 100000),
    maxDepth: boundedLimit(options.maxDepth, DEFAULT_LIMITS.maxDepth, 'maxDepth', 32),
    maxFileBytes: boundedLimit(options.maxFileBytes, DEFAULT_LIMITS.maxFileBytes, 'maxFileBytes', 64 * 1024 * 1024),
    maxTotalBytes: boundedLimit(options.maxTotalBytes, DEFAULT_LIMITS.maxTotalBytes, 'maxTotalBytes', 512 * 1024 * 1024),
  };
  const counts = new Map(REQUIRED_LANGUAGE_ROWS.map(([id, name]) => [id, { id, name, files: 0, bytes: 0 }]));
  const pending = [{ directory: root, depth: 0 }];
  let inspectedEntries = 0;
  let skippedLargeFiles = 0;
  let truncated = false;
  let sourceFiles = 0;
  let sourceBytes = 0;

  while (pending.length) {
    const current = pending.pop();
    let entries;
    try {
      entries = readdirSync(current.directory, { withFileTypes: true })
        .sort((left, right) => left.name.localeCompare(right.name));
    } catch {
      continue;
    }
    for (const entry of entries) {
      inspectedEntries += 1;
      if (inspectedEntries > limits.maxEntries) {
        truncated = true;
        break;
      }
      const absolute = path.join(current.directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (current.depth < limits.maxDepth && !IGNORED_DIRECTORIES.has(entry.name)) {
          pending.push({ directory: absolute, depth: current.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const type = LANGUAGE_BY_EXTENSION.get(path.extname(entry.name).toLowerCase());
      if (!type) continue;
      let info;
      try { info = lstatSync(absolute); } catch { continue; }
      if (info.isSymbolicLink() || !info.isFile()) continue;
      if (info.size > limits.maxFileBytes || sourceBytes + info.size > limits.maxTotalBytes) {
        skippedLargeFiles += 1;
        truncated = true;
        continue;
      }
      const [id, name] = type;
      if (!counts.has(id)) counts.set(id, { id, name, files: 0, bytes: 0 });
      const item = counts.get(id);
      item.files += 1;
      item.bytes += info.size;
      sourceFiles += 1;
      sourceBytes += info.size;
    }
    if (truncated && inspectedEntries > limits.maxEntries) break;
  }

  const backends = new Map(listVerificationBackends().map((backend) => [backend.id, backend]));
  const languages = [...counts.values()].map((language) => {
    const backendId = language.id === 'javascript' || language.id === 'typescript' ? 'node' : language.id;
    const backend = backends.get(backendId);
    return {
      ...language,
      percentage: sourceBytes ? Number((language.bytes / sourceBytes * 100).toFixed(2)) : 0,
      verificationAdapter: backend ? {
        id: backend.id,
        available: true,
        checks: [...backend.checks],
      } : null,
    };
  }).filter((language) => language.files > 0 || REQUIRED_LANGUAGE_ROWS.some(([id]) => id === language.id))
    .sort((left, right) => right.bytes - left.bytes || left.name.localeCompare(right.name));

  return {
    schemaVersion: 1,
    project: root,
    metric: 'recognised-source-file-bytes',
    sourceFiles,
    sourceBytes,
    inspectedEntries,
    skippedLargeFiles,
    truncated,
    languages,
    adapters: [...backends.values()].map((backend) => ({
      id: backend.id,
      name: backend.name,
      checks: [...backend.checks],
      detected: languages.some((language) => (language.id === 'javascript' || language.id === 'typescript' ? 'node' : language.id) === backend.id && language.files > 0),
    })),
    limits,
  };
}
