import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeVerificationStep } from './step.js';

const PYTHON_PROJECT_FILES = ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'ruff.toml', '.ruff.toml', 'mypy.ini', '.mypy.ini', 'pyrightconfig.json', '.pylintrc', 'pylintrc'];
const IGNORED_DIRECTORIES = new Set([
  '.git', '.forge', '.venv', 'venv', 'node_modules', '__pycache__', 'site-packages',
]);
const PYTHON_SYNTAX_CHECK = [
  'import ast',
  'from pathlib import Path',
  "excluded = {'.git', '.forge', '.venv', 'venv', 'node_modules', '__pycache__', 'site-packages'}",
  "files = [item for item in Path('.').rglob('*.py') if not excluded.intersection(item.parts)]",
  "for item in files: ast.parse(item.read_text(encoding='utf-8'), filename=str(item))",
  "print(f'Parsed {len(files)} Python source file(s).')",
].join('\n');

function isRegularConfigFile(projectRoot, filename) {
  try {
    const info = lstatSync(path.join(projectRoot, filename));
    return info.isFile() && !info.isSymbolicLink();
  } catch (cause) {
    if (cause?.code === 'ENOENT' || cause?.code === 'EACCES' || cause?.code === 'EPERM') return false;
    throw cause;
  }
}

export function hasRuffConfiguration(projectRoot) {
  if (isRegularConfigFile(projectRoot, 'ruff.toml')
    || isRegularConfigFile(projectRoot, '.ruff.toml')) return true;
  const pyprojectPath = path.join(projectRoot, 'pyproject.toml');
  if (!isRegularConfigFile(projectRoot, 'pyproject.toml')) return false;
  const content = readFileSync(pyprojectPath, 'utf8');
  return /^\s*\[tool\.ruff(?:\.[^\]]+)?\]\s*(?:#.*)?$/m.test(content);
}

export function hasPylintConfiguration(projectRoot) {
  if (isRegularConfigFile(projectRoot, '.pylintrc')
    || isRegularConfigFile(projectRoot, 'pylintrc')) return true;
  for (const [filename, section] of [
    ['pyproject.toml', /^\s*\[tool\.pylint(?:\.[^\]]+)?\]\s*(?:#.*)?$/m],
    ['setup.cfg', /^\s*\[pylint(?:\.[^\]]+)?\]\s*(?:[#;].*)?$/m],
  ]) {
    if (!isRegularConfigFile(projectRoot, filename)) continue;
    if (section.test(readFileSync(path.join(projectRoot, filename), 'utf8'))) return true;
  }
  return false;
}

export function hasPyrightConfiguration(projectRoot) {
  if (isRegularConfigFile(projectRoot, 'pyrightconfig.json')) return true;
  const pyprojectPath = path.join(projectRoot, 'pyproject.toml');
  if (!isRegularConfigFile(projectRoot, 'pyproject.toml')) return false;
  const content = readFileSync(pyprojectPath, 'utf8');
  return /^\s*\[tool\.pyright(?:\.[^\]]+)?\]\s*(?:#.*)?$/m.test(content);
}

export function hasMypyConfiguration(projectRoot) {
  for (const filename of ['mypy.ini', '.mypy.ini']) {
    if (isRegularConfigFile(projectRoot, filename)) {
      const content = readFileSync(path.join(projectRoot, filename), 'utf8');
      if (/^\s*\[mypy(?:\s*:[^\]]+)?\]\s*(?:[#;].*)?$/m.test(content)) return true;
    }
  }
  for (const [filename, section] of [
    ['pyproject.toml', /^\s*\[tool\.mypy(?:\.[^\]]+)?\]\s*(?:#.*)?$/m],
    ['setup.cfg', /^\s*\[mypy(?:\s*:[^\]]+)?\]\s*(?:[#;].*)?$/m],
  ]) {
    if (!isRegularConfigFile(projectRoot, filename)) continue;
    if (section.test(readFileSync(path.join(projectRoot, filename), 'utf8'))) return true;
  }
  return false;
}

export function isPythonProject(projectRoot) {
  return PYTHON_PROJECT_FILES.some((file) => isRegularConfigFile(projectRoot, file));
}

export function hasPythonTests(projectRoot) {
  const pending = [{ directory: projectRoot, depth: 0 }];
  while (pending.length) {
    const current = pending.pop();
    let entries = [];
    try {
      entries = readdirSync(current.directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && current.depth < 5 && !IGNORED_DIRECTORIES.has(entry.name)) {
        pending.push({ directory: path.join(current.directory, entry.name), depth: current.depth + 1 });
      } else if (entry.isFile() && entry.name.endsWith('.py')
        && (/^test_.*\.py$/.test(entry.name) || /.*_test\.py$/.test(entry.name))) {
        return true;
      }
    }
  }
  return false;
}

export function hasUnittestTests(projectRoot) {
  const pending = [{ directory: projectRoot, depth: 0 }];
  while (pending.length) {
    const current = pending.pop();
    let entries = [];
    try {
      entries = readdirSync(current.directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && current.depth < 5 && !IGNORED_DIRECTORIES.has(entry.name)) {
        pending.push({ directory: path.join(current.directory, entry.name), depth: current.depth + 1 });
      } else if (entry.isFile() && entry.name.endsWith('.py')
        && (/^test_.*\.py$/.test(entry.name) || /.*_test\.py$/.test(entry.name))) {
        const source = readFileSync(path.join(current.directory, entry.name), 'utf8').slice(0, 256 * 1024);
        if (/\bclass\s+[A-Za-z_]\w*\s*\([^)]*\bTestCase\b[^)]*\)/.test(source)) return true;
      }
    }
  }
  return false;
}

export function findPythonExecutable(projectRoot, {
  platform = process.platform,
  spawn = spawnSync,
} = {}) {
  const candidates = platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  for (const candidate of candidates) {
    const result = spawn(candidate, ['--version'], {
      cwd: projectRoot,
      stdio: 'ignore',
      timeout: 5000,
      windowsHide: true,
      shell: false,
    });
    if (result.status === 0) return candidate;
  }
  return candidates[0];
}

export function createPythonChecks(projectRoot, {
  profile = 'standard',
  platform = process.platform,
  pythonCommand,
  spawn = spawnSync,
} = {}) {
  if (!isPythonProject(projectRoot)) return [];
  const python = pythonCommand || findPythonExecutable(projectRoot, { platform, spawn });
  const steps = [
    makeVerificationStep('python', 'syntax', python, ['-c', PYTHON_SYNTAX_CHECK]),
  ];
  if (profile !== 'quick' && hasPythonTests(projectRoot)) {
    steps.push(makeVerificationStep('python', 'tests', python, ['-m', 'pytest', '-q']));
  }
  if (profile !== 'quick' && hasUnittestTests(projectRoot)) {
    steps.push(makeVerificationStep('python', 'unittest', python, ['-m', 'unittest', 'discover', '-v']));
  }
  if (profile !== 'quick' && hasRuffConfiguration(projectRoot)) {
    steps.push(makeVerificationStep('python', 'ruff', python, ['-m', 'ruff', 'check', '.']));
  }
  if (profile !== 'quick' && hasMypyConfiguration(projectRoot)) {
    steps.push(makeVerificationStep('python', 'mypy', python, ['-m', 'mypy', '.']));
  }
  if (profile !== 'quick' && hasPyrightConfiguration(projectRoot)) {
    const command = platform === 'win32' ? 'pyright.cmd' : 'pyright';
    steps.push(makeVerificationStep('python', 'pyright', command, ['--project', projectRoot], {
      shell: platform === 'win32',
    }));
  }
  if (profile !== 'quick' && hasPylintConfiguration(projectRoot)) {
    steps.push(makeVerificationStep('python', 'pylint', python, ['-m', 'pylint', '.']));
  }
  return steps;
}
