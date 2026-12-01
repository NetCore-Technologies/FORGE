import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createVerificationEnvironment, redactExecutionSecrets } from './execution-environment.js';
import { spawn as spawnProcess, spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { setTimeout as scheduleTimer, clearTimeout as clearScheduledTimer } from 'node:timers';
import { setTimeout as sleepTimer } from 'node:timers/promises';
import { createLanguageVerificationChecks } from './adapters/index.js';
import { extendVerificationSteps } from './verification-manifest.js';
import { inspectProjectNpmLockfile } from './lockfile-integrity.js';

const PROFILES = {
  quick: ['lint', 'typecheck', 'test'],
  standard: ['lint', 'typecheck', 'test', 'build'],
  release: ['lint', 'typecheck', 'test', 'build', 'audit', 'check:docs', 'check:website'],
};
function isRegularFileWithoutSymlink(file) {
  try {
    const info = lstatSync(file);
    return info.isFile() && !info.isSymbolicLink();
  } catch (cause) {
    if (cause?.code === 'ENOENT' || cause?.code === 'EACCES' || cause?.code === 'EPERM') return false;
    throw cause;
  }
}

function workspacePatterns(manifest) {
  const value = manifest?.workspaces;
  const patterns = Array.isArray(value) ? value : value && typeof value === 'object' ? value.packages : null;
  return Array.isArray(patterns)
    && patterns.length > 0
    && patterns.every((pattern) => typeof pattern === 'string' && pattern.trim().length > 0);
}

function yarnMajorVersion(manifest) {
  const declared = typeof manifest?.packageManager === 'string' ? manifest.packageManager : '';
  const match = declared.match(/^yarn@(\d+)(?:\.|$)/);
  return match ? Number(match[1]) : null;
}

function isYarnBerry(projectRoot, manifest) {
  const major = yarnMajorVersion(manifest);
  if (major !== null) return major >= 2;
  return isRegularFileWithoutSymlink(path.join(projectRoot, '.yarnrc.yml'));
}

function packageManager(projectRoot, manifest) {
  const declared = typeof manifest.packageManager === 'string' ? manifest.packageManager.split('@')[0] : null;
  if (declared && ['npm', 'pnpm', 'yarn', 'bun'].includes(declared)) return declared;
  if (isRegularFileWithoutSymlink(path.join(projectRoot, 'pnpm-workspace.yaml'))
    || existsSync(path.join(projectRoot, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(path.join(projectRoot, 'yarn.lock'))) return 'yarn';
  if (existsSync(path.join(projectRoot, 'bun.lock')) || existsSync(path.join(projectRoot, 'bun.lockb'))) return 'bun';
  return 'npm';
}

export function createVerificationPlan(projectRoot, { profile = 'standard', platform = process.platform } = {}) {
  if (!Object.hasOwn(PROFILES, profile)) {
    throw new Error('--profile must be one of: quick, standard, release');
  }
  const steps = [];
  const add = (adapter, check, command, args, shell = false) => {
    steps.push({ adapter, name: `${adapter}:${check}`, command, args, shell, timeoutMs: 120_000 });
  };

  const packageFile = path.join(projectRoot, 'package.json');
  let packageManifest = null;
  let packageCommand = platform === 'win32' ? 'npm.cmd' : 'npm';
  let lockfilePreflight = {
    status: 'not-applicable',
    detail: 'No npm package manifest was detected.',
  };
  if (existsSync(packageFile)) {
    let manifest;
    try { manifest = JSON.parse(readFileSync(packageFile, 'utf8')); }
    catch (cause) { throw new Error(`package.json is not valid JSON (${cause.message})`); }
    packageManifest = manifest;
    const scripts = manifest.scripts && typeof manifest.scripts === 'object' ? manifest.scripts : {};
    const manager = packageManager(projectRoot, manifest);
    const pnpmWorkspace = manager === 'pnpm'
      && isRegularFileWithoutSymlink(path.join(projectRoot, 'pnpm-workspace.yaml'));
    const yarnWorkspace = manager === 'yarn' && workspacePatterns(manifest);
    const bunWorkspace = manager === 'bun' && workspacePatterns(manifest);
    const yarnBerry = yarnWorkspace && isYarnBerry(projectRoot, manifest);
    lockfilePreflight = manager === 'npm'
      ? inspectProjectNpmLockfile(projectRoot, manifest)
      : {
        ok: true,
        status: 'not-applicable',
        detail: 'The ' + manager + ' lockfile is managed by its package-manager-specific frozen install mode.',
        errors: [],
      };
    if (!lockfilePreflight.ok && lockfilePreflight.status !== 'not-present') {
      throw new Error('Lockfile integrity preflight failed: ' + lockfilePreflight.errors.join(' '));
    }
    const command = manager === 'bun'
      ? (platform === 'win32' ? 'bun.exe' : 'bun')
      : (platform === 'win32' ? `${manager}.cmd` : manager);
    packageCommand = command;
    for (const check of PROFILES[profile]) {
      const rootHasScript = typeof scripts[check] === 'string' && scripts[check].trim();
      if (pnpmWorkspace) {
        add('node', check, command, [
          '--recursive', '--include-workspace-root', '--if-present', 'run', check,
        ], platform === 'win32');
      } else if (bunWorkspace) {
        if (rootHasScript) add('node', check, command, ['run', check], false);
        add('node', check + ':workspaces', command, [
          'run', '--sequential', '--workspaces', '--if-present', check,
        ], false);
      } else if (yarnWorkspace && !yarnBerry) {
        if (rootHasScript) add('node', check, command, ['run', check], platform === 'win32');
        add('node', check + ':workspaces', command, ['workspaces', 'run', check], platform === 'win32');
      } else if (yarnBerry) {
        add('node', check, command, ['workspaces', 'foreach', '--all', 'run', check], platform === 'win32');
      } else if (rootHasScript) {
        add('node', check, command, ['run', check], platform === 'win32');
      }
    }
    if (profile !== 'quick') {
      const optionalScripts = [
        ['lint:css', 'css'],
        ['lint:html', 'html'],
        ['lint:shell', 'shell'],
      ];
      for (const [script, adapter] of optionalScripts) {
        const rootHasScript = typeof scripts[script] === 'string' && scripts[script].trim();
        if (pnpmWorkspace) {
          add(adapter, 'lint', command, [
            '--recursive', '--include-workspace-root', '--if-present', 'run', script,
          ], platform === 'win32');
        } else if (bunWorkspace) {
          if (rootHasScript) add(adapter, 'lint', command, ['run', script], false);
          add(adapter, 'lint:workspaces', command, [
            'run', '--sequential', '--workspaces', '--if-present', script,
          ], false);
        } else if (yarnWorkspace && !yarnBerry) {
          if (rootHasScript) add(adapter, 'lint', command, ['run', script], platform === 'win32');
          add(adapter, 'lint:workspaces', command, ['workspaces', 'run', script], platform === 'win32');
        } else if (yarnBerry) {
          add(adapter, 'lint', command, ['workspaces', 'foreach', '--all', 'run', script], platform === 'win32');
        } else if (rootHasScript) {
          add(adapter, 'lint', command, ['run', script], platform === 'win32');
        }
      }
    }
  }

  const typescriptConfig = path.join(projectRoot, 'tsconfig.json');
  const localTypeScript = path.join(projectRoot, 'node_modules', '.bin',
    platform === 'win32' ? 'tsc.cmd' : 'tsc');
  if (existsSync(typescriptConfig) && existsSync(localTypeScript)
    && !steps.some((step) => step.name === 'node:typecheck')) {
    add('typescript', 'typecheck', localTypeScript, ['--noEmit'], platform === 'win32');
  }

  steps.push(...createLanguageVerificationChecks(projectRoot, { profile, platform }));

  const manifestConfigured = packageManifest?.forge?.verification !== undefined;
  const plannedSteps = manifestConfigured
    ? extendVerificationSteps({
      projectRoot, manifest: packageManifest, steps, profile, command: packageCommand, platform,
    })
    : steps;
  if (!plannedSteps.length) {
    throw new Error('no supported project checks found; add package.json, pyproject.toml, setup.py, go.mod, Cargo.toml, pom.xml or build.gradle');
  }
  return { profile, lockfilePreflight, steps: plannedSteps };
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
  random = Math.random,
  sleep = waitBeforeRetry,
  spawn = spawnSync,
  onEvent,
  correlationId,
} = {}) {
  if (!Array.isArray(steps) || steps.length > 500) {
    throw new TypeError('steps must be an array containing no more than 500 checks');
  }
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 5) {
    throw new RangeError('retries must be an integer between 0 and 5');
  }
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5000) {
    throw new RangeError('retryDelayMs must be an integer between 0 and 5000');
  }
  if (typeof random !== 'function') throw new TypeError('random must be a function');
  if (typeof sleep !== 'function') throw new TypeError('sleep must be a function');
  if (typeof spawn !== 'function') throw new TypeError('spawn must be a function');
  if (onEvent !== undefined && typeof onEvent !== 'function') throw new TypeError('onEvent must be a function');
  const executionEnvironment = createVerificationEnvironment(projectRoot, env);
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
        env: executionEnvironment,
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
      const randomValue = random();
      if (typeof randomValue !== 'number' || !Number.isFinite(randomValue) || randomValue < 0 || randomValue >= 1) {
        throw new RangeError('random must return a number in the range [0, 1)');
      }
      const jitter = exponentialDelay > 0
        ? Math.floor(randomValue * Math.max(1, exponentialDelay / 2)) : 0;
      sleep(exponentialDelay + jitter);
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
      output: capture ? redactExecutionSecrets(`${result.stdout || ''}${result.stderr || ''}`.slice(-4000), executionEnvironment) : undefined,
    };
    emit({
      type: 'verification.check.completed',
      name: step.name,
      status: completed.status,
      durationMs: completed.durationMs,
      attempts: completed.attempts,
      retryCount: completed.retryCount,
      exitCode: completed.exitCode,
      errorCode: result.error && typeof result.error.code === 'string' ? result.error.code : null,
      ...(capture && completed.output ? { output: completed.output } : {}),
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
  sleep = sleepTimer,
  random = Math.random,
  onEvent,
  correlationId,
  signal,
  failFast = false,
  concurrency = 1,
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
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new RangeError('concurrency must be an integer between 1 and 8');
  }
  if (!Array.isArray(steps) || steps.length > 500) {
    throw new TypeError('steps must be an array containing no more than 500 checks');
  }
  const hasDependencies = steps.some((step) => (
    step?.dependsOn !== undefined || step?.runWhen !== undefined
  ));
  const nameToIndex = new Map();
  if (hasDependencies) {
    for (let index = 0; index < steps.length; index += 1) {
      const name = steps[index]?.name;
      if (typeof name !== 'string' || !name.trim() || name.length > 160
        || /[\u0000-\u001f]/.test(name) || nameToIndex.has(name)) {
        throw new TypeError('Dependency-aware checks must have unique, valid names.');
      }
      nameToIndex.set(name, index);
    }
    const unresolved = new Set(nameToIndex.keys());
    const dependencies = new Map();
    for (const step of steps) {
      const names = step.dependsOn === undefined ? [] : step.dependsOn;
      if (!Array.isArray(names) || names.length > 50
        || names.some((name) => typeof name !== 'string' || !nameToIndex.has(name))
        || new Set(names).size !== names.length || names.includes(step.name)) {
        throw new TypeError('Each dependsOn entry must reference up to 50 unique, other checks in this plan.');
      }
      dependencies.set(step.name, names);
      if (step.runWhen !== undefined) {
        const condition = step.runWhen;
        if (!condition || typeof condition !== 'object' || Array.isArray(condition)
          || Object.keys(condition).some((key) => !['check', 'status'].includes(key))
          || typeof condition.check !== 'string'
          || !names.includes(condition.check)
          || !['passed', 'failed', 'error', 'skipped', 'cancelled'].includes(condition.status)) {
          throw new TypeError('A conditional check must reference one dependency and a supported terminal status.');
        }
      }
    }
    const ordered = new Set();
    while (unresolved.size) {
      const ready = [...unresolved].find((name) => dependencies.get(name).every((dependency) => ordered.has(dependency)));
      if (!ready) throw new Error('Verification dependencies contain a cycle.');
      unresolved.delete(ready);
      ordered.add(ready);
    }
  }
  for (const step of steps) {
    const retryBudget = step.retryBudget === undefined ? retries : step.retryBudget;
    if (!Number.isSafeInteger(retryBudget) || retryBudget < 0 || retryBudget > 5) {
      throw new RangeError('step retryBudget must be an integer between 0 and 5');
    }
  }
  if (typeof spawn !== 'function') throw new TypeError('spawn must be a function');
  const executionEnvironment = createVerificationEnvironment(projectRoot, env);

  const emit = (event) => {
    if (onEvent) onEvent({ ...event, correlationId, timestamp: new Date().toISOString() });
  };
  const results = new Array(steps.length);
  let hasFailed = false;
  let cancellationObserved = false;

  const skip = (index, reason, detail) => {
    const step = steps[index];
    const messages = {
      'fail-fast': 'Skipped because an earlier verification check failed.',
      cancelled: 'Skipped because verification was cancelled.',
      condition: 'Skipped because the manifest condition did not match.',
      'dependency-failed': 'Skipped because a prerequisite check did not pass.',
    };
    const skipped = {
      name: step.name, status: 'skipped', exitCode: null, signal: null,
      durationMs: 0, attempts: 0, retryCount: 0,
      error: typeof detail === 'string' && detail ? detail : messages[reason] || messages.cancelled,
      output: undefined,
    };
    results[index] = skipped;
    emit({ type: 'verification.check.skipped', name: step.name, status: 'skipped', reason });
  };

  const executeStep = async (index) => {
    const step = steps[index];
    if (signal?.aborted || cancellationObserved) {
      cancellationObserved = true;
      skip(index, 'cancelled');
      return;
    }
    if (step.enabled === false) {
      skip(index, 'condition', step.skipReason);
      return;
    }
    if (step.runWhen) {
      const actual = results[nameToIndex.get(step.runWhen.check)]?.status;
      if (actual !== step.runWhen.status) {
        skip(index, 'condition',
          'Skipped because ' + step.runWhen.check + ' finished as ' + actual
          + '; the condition requires ' + step.runWhen.status + '.');
        return;
      }
    }
    const failedDependency = (step.dependsOn || []).find((name) => (
      name !== step.runWhen?.check
      && results[nameToIndex.get(name)]?.status !== 'passed'
    ));
    if (failedDependency) {
      skip(index, 'dependency-failed', 'Skipped because prerequisite ' + failedDependency + ' did not pass.');
      return;
    }
    if (failFast && hasFailed && !step.runWhen) {
      skip(index, 'fail-fast');
      return;
    }

    const retryBudget = step.retryBudget === undefined ? retries : step.retryBudget;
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
        capture, env: executionEnvironment, timeoutMs: stepTimeout, signal, maxOutputBytes, killGraceMs, spawn,
      });
      const transient = result.status === 'error' && ASYNC_TRANSIENT_SPAWN_ERRORS.has(result.errorCode);
      if (!transient || attempts > retryBudget || signal?.aborted) break;
      emit({ type: 'verification.check.retrying', name: step.name, attempt: attempts, reason: result.errorCode });
      const delay = Math.min(1000, retryDelayMs * (2 ** (attempts - 1)));
      const randomValue = random();
      if (typeof randomValue !== 'number' || !Number.isFinite(randomValue) || randomValue < 0 || randomValue >= 1) {
        throw new RangeError('random must return a number in the range [0, 1)');
      }
      const jitter = delay > 0 ? Math.floor(randomValue * Math.max(1, delay / 2)) : 0;
      if (delay + jitter > 0) {
        try { await sleep(delay + jitter, undefined, { signal }); }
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
      output: redactExecutionSecrets(result.output || '', executionEnvironment) || undefined,
    };
    results[index] = completed;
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
    if (completed.status === 'cancelled') cancellationObserved = true;
  };

  const pending = steps.map((_, index) => index);
  let activeWorkers = 0;
  const waiters = [];
  const wakeWorkers = () => {
    for (const wake of waiters.splice(0)) wake();
  };
  const worker = async () => {
    while (true) {
      const readyPosition = pending.findIndex((index) => (
        (steps[index].dependsOn || []).every((name) => (
          results[nameToIndex.get(name)] !== undefined
        ))
      ));
      if (readyPosition < 0) {
        if (!pending.length) return;
        if (activeWorkers === 0) throw new Error('Verification dependency graph could not make progress.');
        await new Promise((resolve) => waiters.push(resolve));
        continue;
      }
      const [index] = pending.splice(readyPosition, 1);
      activeWorkers += 1;
      try {
        await executeStep(index);
      } finally {
        activeWorkers -= 1;
        wakeWorkers();
      }
    }
  };
  const workerCount = Math.min(concurrency, Math.max(1, steps.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
