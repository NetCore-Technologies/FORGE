import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { spawn as spawnProcess, spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { setTimeout as scheduleTimer, clearTimeout as clearScheduledTimer } from 'node:timers';
import { setTimeout as sleepTimer } from 'node:timers/promises';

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


const ASYNC_TRANSIENT_SPAWN_ERRORS = new Set(['EAGAIN', 'EMFILE', 'ENFILE', 'ENOMEM', 'EINTR']);

function signalProcessTree(child, signalName) {
  if (!child) return;
  try {
    if (process.platform === 'win32' || !child.pid) {
      child.kill(signalName);
    } else {
      process.kill(-child.pid, signalName);
    }
  } catch {
    try { child.kill(signalName); } catch { /* process may have exited between close and signal */ }
  }
}

function runVerificationChild(step, projectRoot, {
  capture,
  env,
  timeoutMs,
  signal,
  maxOutputBytes,
  killGraceMs,
  spawn = spawnProcess,
}) {
  return new Promise((resolve) => {
    let child;
    let spawnError = null;
    let timedOut = false;
    let cancelled = false;
    let outputLimitExceeded = false;
    let settled = false;
    let timeoutHandle;
    let forceKillHandle;
    let outputBytes = 0;
    const stdout = [];
    const stderr = [];

    const finish = (code, childSignal) => {
      if (settled) return;
      settled = true;
      clearScheduledTimer(timeoutHandle);
      clearScheduledTimer(forceKillHandle);
      signal?.removeEventListener('abort', onAbort);
      const output = capture
        ? Buffer.concat([...stdout, ...stderr]).subarray(-4000).toString('utf8')
        : undefined;
      let status = code === 0 ? 'passed' : 'failed';
      let error;
      let errorCode = spawnError?.code || null;
      if (cancelled) {
        status = 'cancelled';
        error = signal?.reason instanceof Error ? signal.reason.message : 'Verification cancelled by the caller.';
      } else if (timedOut) {
        status = 'error';
        errorCode = 'ETIMEDOUT';
        error = 'Verification step timed out after ' + timeoutMs + ' ms.';
      } else if (outputLimitExceeded) {
        status = 'error';
        errorCode = 'EOUTPUTLIMIT';
        error = 'Verification step exceeded the ' + maxOutputBytes + '-byte output limit.';
      } else if (spawnError) {
        status = 'error';
        error = spawnError.message;
      }
      resolve({
        status,
        exitCode: typeof code === 'number' ? code : null,
        signal: childSignal || null,
        error,
        errorCode,
        output,
      });
    };

    const terminate = (reason) => {
      if (settled || !child) return;
      if (reason === 'timeout') timedOut = true;
      if (reason === 'cancelled') cancelled = true;
      signalProcessTree(child, 'SIGTERM');
      if (!forceKillHandle) {
        forceKillHandle = scheduleTimer(() => {
          if (process.platform === 'win32' && child.pid) {
            const killer = spawnProcess('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
              stdio: 'ignore', windowsHide: true, shell: false,
            });
            killer.on('error', () => signalProcessTree(child, 'SIGKILL'));
          } else {
            signalProcessTree(child, 'SIGKILL');
          }
        }, killGraceMs);
      }
    };

    const onAbort = () => terminate('cancelled');

    const collect = (target, chunk) => {
      if (!capture || settled) return;
      const bytes = Buffer.from(chunk);
      if (outputBytes + bytes.length > maxOutputBytes) {
        outputLimitExceeded = true;
        terminate('output-limit');
        return;
      }
      outputBytes += bytes.length;
      target.push(bytes);
    };

    try {
      child = spawn(step.command, step.args, {
        cwd: projectRoot,
        env,
        stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
        detached: process.platform !== 'win32',
        windowsHide: true,
        shell: Boolean(step.shell),
      });
    } catch (cause) {
      spawnError = cause;
      finish(null, null);
      return;
    }

    if (capture) {
      child.stdout?.on('data', (chunk) => collect(stdout, chunk));
      child.stderr?.on('data', (chunk) => collect(stderr, chunk));
    }
    child.once('error', (cause) => { spawnError = cause; });
    child.once('close', (code, childSignal) => finish(code, childSignal));
    timeoutHandle = scheduleTimer(() => terminate('timeout'), timeoutMs);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runVerificationPlanAsync(steps, projectRoot, {
  capture = false,
  env = process.env,
  timeoutMs,
  retries = 0,
  retryDelayMs = 100,
  onEvent,
  correlationId,
  signal,
  failFast = false,
  maxOutputBytes = 2 * 1024 * 1024,
  killGraceMs = 1000,
  spawn = spawnProcess,
} = {}) {
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 5) {
    throw new RangeError('retries must be an integer between 0 and 5');
  }
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5000) {
    throw new RangeError('retryDelayMs must be an integer between 0 and 5000');
  }
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1024 || maxOutputBytes > 16 * 1024 * 1024) {
    throw new RangeError('maxOutputBytes must be between 1024 and 16777216 bytes');
  }
  if (!Number.isSafeInteger(killGraceMs) || killGraceMs < 100 || killGraceMs > 10000) {
    throw new RangeError('killGraceMs must be between 100 and 10000 milliseconds');
  }
  if (onEvent !== undefined && typeof onEvent !== 'function') throw new TypeError('onEvent must be a function');
  if (signal !== undefined && (!signal || typeof signal.aborted !== 'boolean' || typeof signal.addEventListener !== 'function')) {
    throw new TypeError('signal must be an AbortSignal');
  }
  if (typeof failFast !== 'boolean') throw new TypeError('failFast must be a boolean');
  if (typeof spawn !== 'function') throw new TypeError('spawn must be a function');

  const emit = (event) => {
    if (onEvent) onEvent({ ...event, correlationId, timestamp: new Date().toISOString() });
  };
  const results = [];
  let hasFailed = false;
  let wasCancelled = false;

  for (const step of steps) {
    if (signal?.aborted || wasCancelled) {
      wasCancelled = true;
      const skipped = {
        name: step.name, status: 'skipped', exitCode: null, signal: null,
        durationMs: 0, attempts: 0, retryCount: 0,
        error: 'Skipped because verification was cancelled.', output: undefined,
      };
      results.push(skipped);
      emit({ type: 'verification.check.skipped', name: step.name, reason: 'cancelled' });
      continue;
    }
    if (failFast && hasFailed) {
      const skipped = {
        name: step.name, status: 'skipped', exitCode: null, signal: null,
        durationMs: 0, attempts: 0, retryCount: 0,
        error: 'Skipped because an earlier verification check failed.', output: undefined,
      };
      results.push(skipped);
      emit({ type: 'verification.check.skipped', name: step.name, reason: 'fail-fast' });
      continue;
    }

    const retryBudget = step.retryBudget === undefined ? retries : step.retryBudget;
    if (!Number.isSafeInteger(retryBudget) || retryBudget < 0 || retryBudget > 5) {
      throw new RangeError('step retryBudget must be an integer between 0 and 5');
    }
    const stepTimeout = Number.isSafeInteger(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : step.timeoutMs || 120_000;
    const started = Date.now();
    let result;
    let attempts = 0;
    emit({ type: 'verification.check.started', name: step.name, attempt: 1 });

    while (attempts <= retryBudget) {
      if (signal?.aborted) {
        result = { status: 'cancelled', exitCode: null, signal: null, error: 'Verification cancelled before this retry could start.', errorCode: null, output: undefined };
        break;
      }
      attempts += 1;
      result = await runVerificationChild(step, projectRoot, {
        capture, env, timeoutMs: stepTimeout, signal, maxOutputBytes, killGraceMs, spawn,
      });
      const transient = result.status === 'error' && ASYNC_TRANSIENT_SPAWN_ERRORS.has(result.errorCode);
      if (!transient || attempts > retryBudget || signal?.aborted) break;
      emit({ type: 'verification.check.retrying', name: step.name, attempt: attempts, reason: result.errorCode });
      const delay = Math.min(1000, retryDelayMs * (2 ** (attempts - 1)));
      const jitter = delay > 0 ? Math.floor(Math.random() * Math.max(1, delay / 2)) : 0;
      if (delay + jitter > 0) {
        try { await sleepTimer(delay + jitter, undefined, { signal }); }
        catch { /* the next loop observes the aborted signal and marks the step cancelled */ }
      }
    }

    if (!result) result = { status: 'cancelled', exitCode: null, signal: null, error: 'Verification cancelled.', errorCode: null, output: undefined };
    const completed = {
      name: step.name,
      status: result.status,
      exitCode: result.exitCode,
      signal: result.signal,
      durationMs: Date.now() - started,
      attempts,
      retryCount: attempts - 1,
      error: result.error,
      errorCode: result.errorCode,
      output: result.output,
    };
    results.push(completed);
    emit({
      type: completed.status === 'cancelled' ? 'verification.check.cancelled' : 'verification.check.completed',
      name: step.name,
      status: completed.status,
      durationMs: completed.durationMs,
      attempts,
      retryCount: completed.retryCount,
      exitCode: completed.exitCode,
      errorCode: completed.errorCode,
    });
    if (completed.status === 'failed' || completed.status === 'error') hasFailed = true;
    if (completed.status === 'cancelled') wasCancelled = true;
  }
  return results;
}
