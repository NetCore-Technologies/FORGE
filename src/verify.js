import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PROFILES = {
  quick: ['lint', 'typecheck', 'test'],
  standard: ['lint', 'typecheck', 'test', 'build'],
  release: ['lint', 'typecheck', 'test', 'build', 'audit', 'check:docs', 'check:website'],
};
const PYTHON_SYNTAX_CHECK = [
  'import ast',
  'from pathlib import Path',
  "excluded = {'.git', '.forge', '.venv', 'venv', 'node_modules', '__pycache__', 'site-packages'}",
  "files = [item for item in Path('.').rglob('*.py') if not excluded.intersection(item.parts)]",
  "for item in files: ast.parse(item.read_text(encoding='utf-8'), filename=str(item))",
  "print(f'Parsed {len(files)} Python source file(s).')",
].join('\n');

function packageManager(projectRoot, manifest) {
  const declared = typeof manifest.packageManager === 'string' ? manifest.packageManager.split('@')[0] : null;
  if (declared && ['npm', 'pnpm', 'yarn', 'bun'].includes(declared)) return declared;
  if (existsSync(path.join(projectRoot, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(path.join(projectRoot, 'yarn.lock'))) return 'yarn';
  if (existsSync(path.join(projectRoot, 'bun.lock')) || existsSync(path.join(projectRoot, 'bun.lockb'))) return 'bun';
  return 'npm';
}

function hasPythonTests(root) {
  const ignored = new Set(['.git', '.forge', '.venv', 'venv', 'node_modules', '__pycache__', 'site-packages']);
  const pending = [{ directory: root, depth: 0 }];
  while (pending.length) {
    const current = pending.pop();
    let entries = [];
    try { entries = readdirSync(current.directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isDirectory() && current.depth < 5 && !ignored.has(entry.name)) {
        pending.push({ directory: path.join(current.directory, entry.name), depth: current.depth + 1 });
      } else if (entry.isFile() && entry.name.endsWith('.py')
        && (/^test_.*\.py$/.test(entry.name) || /.*_test\.py$/.test(entry.name))) {
        return true;
      }
    }
  }
  return false;
}

function pythonExecutable(root) {
  const candidates = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  for (const candidate of candidates) {
    const result = spawnSync(candidate, ['--version'], { cwd: root, stdio: 'ignore', timeout: 5000 });
    if (result.status === 0) return candidate;
  }
  return candidates[0];
}

export function createVerificationPlan(projectRoot, { profile = 'standard' } = {}) {
  if (!Object.hasOwn(PROFILES, profile)) {
    throw new Error('--profile must be one of: quick, standard, release');
  }
  const steps = [];
  const add = (adapter, check, command, args, shell = false) => {
    steps.push({ adapter, name: `${adapter}:${check}`, command, args, shell, timeoutMs: 120_000 });
  };

  const packageFile = path.join(projectRoot, 'package.json');
  if (existsSync(packageFile)) {
    let manifest;
    try { manifest = JSON.parse(readFileSync(packageFile, 'utf8')); }
    catch (cause) { throw new Error(`package.json is not valid JSON (${cause.message})`); }
    const scripts = manifest.scripts && typeof manifest.scripts === 'object' ? manifest.scripts : {};
    const manager = packageManager(projectRoot, manifest);
    const command = process.platform === 'win32' ? `${manager}.cmd` : manager;
    for (const check of PROFILES[profile]) {
      if (typeof scripts[check] === 'string' && scripts[check].trim()) {
        add('node', check, command, ['run', check], process.platform === 'win32');
      }
    }
    if (profile !== 'quick') {
      const optionalScripts = [
        ['lint:css', 'css'],
        ['lint:html', 'html'],
        ['lint:shell', 'shell'],
      ];
      for (const [script, adapter] of optionalScripts) {
        if (typeof scripts[script] === 'string' && scripts[script].trim()) {
          add(adapter, 'lint', command, ['run', script], process.platform === 'win32');
        }
      }
    }
  }

  const typescriptConfig = path.join(projectRoot, 'tsconfig.json');
  const localTypeScript = path.join(projectRoot, 'node_modules', '.bin',
    process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  if (existsSync(typescriptConfig) && existsSync(localTypeScript)
    && !steps.some((step) => step.name === 'node:typecheck')) {
    add('typescript', 'typecheck', localTypeScript, ['--noEmit'], process.platform === 'win32');
  }

  const hasPython = ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt']
    .some((file) => existsSync(path.join(projectRoot, file)));
  if (hasPython) {
    const python = pythonExecutable(projectRoot);
    add('python', 'syntax', python, ['-c', PYTHON_SYNTAX_CHECK]);
    if (profile !== 'quick' && hasPythonTests(projectRoot)) add('python', 'tests', python, ['-m', 'pytest', '-q']);
    if (profile === 'release' && existsSync(path.join(projectRoot, 'pyproject.toml'))) {
      const pyproject = readFileSync(path.join(projectRoot, 'pyproject.toml'), 'utf8');
      if (/\[tool\.ruff\]/.test(pyproject)) add('python', 'ruff', python, ['-m', 'ruff', 'check', '.']);
      if (/\[tool\.mypy\]/.test(pyproject)) add('python', 'mypy', python, ['-m', 'mypy', '.']);
    }
  }

  if (existsSync(path.join(projectRoot, 'go.mod'))) {
    add('go', 'tests', 'go', ['test', ...(profile === 'release' ? ['-race'] : []), './...']);
    if (profile !== 'quick') add('go', 'vet', 'go', ['vet', './...']);
  }
  if (existsSync(path.join(projectRoot, 'Cargo.toml'))) {
    add('rust', 'tests', 'cargo', ['test', '--all-targets']);
    if (profile !== 'quick') add('rust', 'format', 'cargo', ['fmt', '--all', '--', '--check']);
    if (profile === 'release') add('rust', 'clippy', 'cargo', ['clippy', '--all-targets', '--', '-D', 'warnings']);
  }

  const mavenProject = existsSync(path.join(projectRoot, 'pom.xml'));
  if (mavenProject) {
    const wrapper = process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw';
    const wrapperPath = path.join(projectRoot, wrapper);
    const command = existsSync(wrapperPath) ? wrapperPath : 'mvn';
    add('java', 'maven', command, ['-B', 'verify'], process.platform === 'win32' && command.endsWith('.cmd'));
  }

  const gradleProject = ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']
    .some((file) => existsSync(path.join(projectRoot, file)));
  if (gradleProject) {
    const wrapper = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';
    const wrapperPath = path.join(projectRoot, wrapper);
    const command = existsSync(wrapperPath) ? wrapperPath : 'gradle';
    add('java', 'gradle', command, ['check'], process.platform === 'win32' && command.endsWith('.bat'));
  }

  if (!steps.length) {
    throw new Error('no supported project checks found; add package.json, pyproject.toml, setup.py, go.mod, Cargo.toml, pom.xml or build.gradle');
  }
  return { profile, steps };
}

const TRANSIENT_SPAWN_ERRORS = new Set(['EAGAIN', 'EMFILE', 'ENFILE', 'ENOMEM', 'EINTR']);

function waitBeforeRetry(milliseconds) {
  if (milliseconds > 0) {
    const signal = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    Atomics.wait(signal, 0, 0, milliseconds);
  }
}

export function runVerificationPlan(steps, projectRoot, {
  capture = false,
  env = process.env,
  timeoutMs,
  retries = 0,
  retryDelayMs = 100,
  spawn = spawnSync,
  onEvent,
  correlationId,
} = {}) {
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 5) {
    throw new RangeError('retries must be an integer between 0 and 5');
  }
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5000) {
    throw new RangeError('retryDelayMs must be an integer between 0 and 5000');
  }
  if (typeof spawn !== 'function') throw new TypeError('spawn must be a function');
  if (onEvent !== undefined && typeof onEvent !== 'function') throw new TypeError('onEvent must be a function');
  const emit = (event) => {
    if (onEvent) onEvent({ ...event, correlationId, timestamp: new Date().toISOString() });
  };

  return steps.map((step) => {
    const retryBudget = step.retryBudget === undefined ? retries : step.retryBudget;
    if (!Number.isSafeInteger(retryBudget) || retryBudget < 0 || retryBudget > 5) {
      throw new RangeError('step retryBudget must be an integer between 0 and 5');
    }
    const started = Date.now();
    let result;
    emit({ type: 'verification.check.started', name: step.name, attempt: 1 });
    let attempts = 0;
    while (attempts <= retryBudget) {
      attempts += 1;
      result = spawn(step.command, step.args, {
        cwd: projectRoot,
        env,
        encoding: 'utf8',
        stdio: capture ? 'pipe' : 'inherit',
        timeout: Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : step.timeoutMs || 120_000,
        maxBuffer: 2 * 1024 * 1024,
        shell: step.shell,
      });
      const transientSpawnFailure = result.error && TRANSIENT_SPAWN_ERRORS.has(result.error.code);
      if (!transientSpawnFailure || attempts > retryBudget) break;
      emit({ type: 'verification.check.retrying', name: step.name, attempt: attempts, reason: result.error.code });
      const exponentialDelay = Math.min(1000, retryDelayMs * (2 ** (attempts - 1)));
      const jitter = exponentialDelay > 0 ? Math.floor(Math.random() * Math.max(1, exponentialDelay / 2)) : 0;
      waitBeforeRetry(exponentialDelay + jitter);
    }
    const completed = {
      name: step.name,
      status: result.error ? 'error' : result.status === 0 ? 'passed' : 'failed',
      exitCode: typeof result.status === 'number' ? result.status : null,
      signal: result.signal || null,
      durationMs: Date.now() - started,
      attempts,
      retryCount: attempts - 1,
      error: result.error?.message,
      output: capture ? `${result.stdout || ''}${result.stderr || ''}`.slice(-4000) : undefined,
    };
    emit({
      type: 'verification.check.completed',
      name: step.name,
      status: completed.status,
      durationMs: completed.durationMs,
      attempts: completed.attempts,
      retryCount: completed.retryCount,
      exitCode: completed.exitCode,
    });
    return completed;
  });
}
