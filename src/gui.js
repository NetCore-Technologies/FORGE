import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createVerificationPlan } from './verify.js';
import { createDefaultPolicy, evaluateToolPolicy, normalizePolicy } from './policy.js';

const GUI_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'gui');
const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/assets/dashboard.css', ['dashboard.css', 'text/css; charset=utf-8']],
  ['/assets/dashboard.js', ['dashboard.js', 'text/javascript; charset=utf-8']],
  ['/assets/forge-mark.svg', ['forge-mark.svg', 'image/svg+xml']],
]);

function readBoundedFile(file, maxBytes) {
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const info = fstatSync(descriptor);
    if (!info.isFile()) throw new Error('input must be a regular file');
    if (info.size > maxBytes) throw new Error('input exceeds the configured read limit');
    return readFileSync(descriptor, 'utf8');
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function status(projectRoot, name, relativePath, directory = false) {
  try {
    const info = statSync(path.join(projectRoot, relativePath));
    const ok = directory ? info.isDirectory() : info.isFile();
    return { name, path: relativePath, status: ok ? 'ready' : 'missing', detail: ok ? 'Available' : 'Missing' };
  } catch {
    return { name, path: relativePath, status: 'missing', detail: 'Missing' };
  }
}

function readPackage(projectRoot) {
  try {
    return JSON.parse(readBoundedFile(path.join(projectRoot, 'package.json'), 256 * 1024));
  } catch {
    return {};
  }
}

function detectToolchains(projectRoot) {
  const manifests = [
    ['package.json', 'Node.js'], ['pyproject.toml', 'Python'], ['setup.py', 'Python'],
    ['go.mod', 'Go'], ['Cargo.toml', 'Rust'], ['pom.xml', 'Java / Maven'],
    ['build.gradle', 'Java / Gradle'], ['build.gradle.kts', 'Java / Gradle'],
    ['settings.gradle', 'Java / Gradle'], ['settings.gradle.kts', 'Java / Gradle'],
    ['tsconfig.json', 'TypeScript'], ['Gemfile', 'Ruby'], ['composer.json', 'PHP'],
  ];
  const result = new Set();
  for (const [file, label] of manifests) {
    try { if (statSync(path.join(projectRoot, file)).isFile()) result.add(label); } catch { /* Expected when a manifest is absent. */ }
  }

  const languageByExtension = new Map([
    ['.ts', 'TypeScript'], ['.tsx', 'TypeScript'], ['.mts', 'TypeScript'], ['.cts', 'TypeScript'],
    ['.js', 'JavaScript'], ['.jsx', 'JavaScript'], ['.mjs', 'JavaScript'], ['.cjs', 'JavaScript'],
    ['.css', 'CSS'], ['.html', 'HTML'], ['.htm', 'HTML'],
    ['.sh', 'Shell'], ['.bash', 'Shell'], ['.zsh', 'Shell'], ['.fish', 'Shell'],
    ['.ps1', 'Shell'], ['.psm1', 'Shell'], ['.bat', 'Shell'], ['.cmd', 'Shell'],
    ['.py', 'Python'], ['.java', 'Java'], ['.rs', 'Rust'], ['.go', 'Go'],
    ['.c', 'C'], ['.h', 'C'], ['.cc', 'C++'], ['.cpp', 'C++'], ['.cxx', 'C++'],
    ['.hpp', 'C++'], ['.hxx', 'C++'], ['.cs', 'C# / .NET'], ['.php', 'PHP'],
    ['.rb', 'Ruby'], ['.swift', 'Swift'], ['.kt', 'Kotlin'], ['.kts', 'Kotlin'],
    ['.scala', 'Scala'], ['.sql', 'SQL'],
  ]);
  const otherSourceExtensions = new Set(['.dart', '.ex', '.exs', '.elm', '.lua', '.pl', '.r', '.jl', '.m', '.mm', '.vue', '.svelte']);
  const ignored = new Set([
    '.git', '.forge', 'node_modules', 'vendor', '.venv', 'venv', '__pycache__',
    'dist', 'build', 'coverage', 'target', '.next', '.cache', 'out',
  ]);
  const pending = [{ directory: projectRoot, depth: 0 }];
  let inspected = 0;
  while (pending.length && inspected < 3000) {
    const current = pending.pop();
    let entries = [];
    try { entries = readdirSync(current.directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      inspected += 1;
      if (inspected > 3000) break;
      if (entry.isDirectory() && current.depth < 5 && !ignored.has(entry.name)) {
        pending.push({ directory: path.join(current.directory, entry.name), depth: current.depth + 1 });
      } else if (entry.isFile()) {
        const extension = path.extname(entry.name).toLowerCase();
        const language = languageByExtension.get(extension);
        if (language) result.add(language);
        else if (otherSourceExtensions.has(extension)) result.add('Other');
      }
    }
  }
  return [...result].sort((left, right) => left.localeCompare(right));
}

function readGitContext(projectRoot) {
  const branch = spawnSync('git', ['branch', '--show-current'], { cwd: projectRoot, encoding: 'utf8', stdio: 'pipe', timeout: 5000 });
  if (branch.status !== 0) return { available: false, branch: 'Not a Git repository', dirty: false };
  const status = spawnSync('git', ['status', '--short'], { cwd: projectRoot, encoding: 'utf8', stdio: 'pipe', timeout: 5000 });
  return { available: true, branch: branch.stdout.trim() || 'Detached HEAD', dirty: status.status === 0 && Boolean(status.stdout.trim()) };
}

function readEvents(projectRoot) {
  try {
    return readBoundedFile(path.join(projectRoot, '.forge', 'events.jsonl'), 2 * 1024 * 1024)
      .split(/\r?\n/).filter(Boolean).slice(-12).reverse().flatMap((line) => {
        try {
          const event = JSON.parse(line);
          return [{
            id: typeof event.id === 'string' ? event.id : '',
            timestamp: typeof event.timestamp === 'string' ? event.timestamp : '',
            type: typeof event.type === 'string' ? event.type : 'event',
            status: typeof event.status === 'string' ? event.status : 'recorded',
            detail: typeof event.tool === 'string' ? event.tool
              : typeof event.action === 'string' ? event.action
                : typeof event.reason === 'string' ? event.reason : '',
            correlationId: typeof event.correlationId === 'string' ? event.correlationId : '',
            profile: typeof event.profile === 'string' ? event.profile : '',
            reason: typeof event.reason === 'string' ? event.reason : '',
            checks: Array.isArray(event.checks) ? event.checks.slice(0, 50).map((check) => ({
              name: typeof check.name === 'string' ? check.name : 'check',
              status: typeof check.status === 'string' ? check.status : 'unknown',
            })) : [],
          }];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

export function getGuiOverview(projectRoot) {
  const manifest = readPackage(projectRoot);
  const checks = [
    status(projectRoot, 'Project README', 'README.md'),
    status(projectRoot, 'Open-source licence', 'LICENSE'),
    status(projectRoot, 'Security policy', 'SECURITY.md'),
    status(projectRoot, 'Contribution guide', 'CONTRIBUTING.md'),
    status(projectRoot, 'Code of Conduct', 'CODE_OF_CONDUCT.md'),
    status(projectRoot, 'Documentation', 'docs', true),
    status(projectRoot, 'GitHub workflows', '.github/workflows', true),
    status(projectRoot, 'CLI test suite', 'test/cli.test.js'),
    status(projectRoot, 'Package lockfile', 'package-lock.json'),
  ];
  let policy = { status: 'default-deny', default: 'deny', allowCount: 0, denyCount: 0, allow: [], deny: [] };
  try {
    const raw = readBoundedFile(path.join(projectRoot, '.forge', 'policy.json'), 64 * 1024);
    const normalized = normalizePolicy(JSON.parse(raw));
    policy = {
      status: 'configured',
      default: normalized.default,
      allowCount: normalized.allow.length,
      denyCount: normalized.deny.length,
      allow: normalized.allow.slice(0, 20),
      deny: normalized.deny.slice(0, 20),
    };
  } catch (cause) {
    if (cause && cause.code !== 'ENOENT') policy.status = 'invalid';
  }
  let configuration = { version: null, verificationProfile: 'standard', maxEvents: 5000 };
  try {
    const raw = readBoundedFile(path.join(projectRoot, '.forge', 'config.json'), 64 * 1024);
    const config = JSON.parse(raw);
    configuration = {
      version: Number.isSafeInteger(config.version) ? config.version : null,
      verificationProfile: config.version === 2 && ['quick', 'standard', 'release'].includes(config.verification?.profile)
        ? config.verification.profile : 'standard',
      maxEvents: config.version === 2 && Number.isSafeInteger(config.retention?.maxEvents)
        ? config.retention.maxEvents : 5000,
    };
  } catch (cause) {
    if (cause && cause.code !== 'ENOENT') configuration.version = 'invalid';
  }
  const activity = readEvents(projectRoot);
  const latestVerification = activity.find((event) => event.type === 'verification') || null;
  const verification = latestVerification ? {
    status: latestVerification.status,
    timestamp: latestVerification.timestamp,
    profile: latestVerification.profile || 'unknown',
    correlationId: latestVerification.correlationId,
    checks: latestVerification.checks,
    total: latestVerification.checks.length,
    passed: latestVerification.checks.filter((check) => check.status === 'passed').length,
  } : null;
  const pass = checks.filter((item) => item.status === 'ready').length;
  return {
    generatedAt: new Date().toISOString(),
    project: {
      name: typeof manifest.name === 'string' ? manifest.name : path.basename(projectRoot),
      version: typeof manifest.version === 'string' ? manifest.version : 'unversioned',
      root: projectRoot,
    },
    runtime: { node: process.versions.node, platform: os.platform(), architecture: os.arch() },
    readiness: { checks, pass, warn: checks.length - pass, total: checks.length },
    policy,
    configuration,
    verification,
    activity,
    toolchains: detectToolchains(projectRoot),
    git: readGitContext(projectRoot),
    capabilities: {
      scriptCount: manifest.scripts && typeof manifest.scripts === 'object' ? Object.keys(manifest.scripts).length : 0,
      runtimeDependencies: manifest.dependencies && typeof manifest.dependencies === 'object' ? Object.keys(manifest.dependencies).length : 0,
    },
  };
}

function send(response, method, code, type, payload) {
  response.statusCode = code;
  response.setHeader('Content-Type', type);
  response.setHeader('Content-Length', Buffer.byteLength(payload));
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  if (method === 'HEAD') response.end();
  else response.end(payload);
}

export function createGuiServer(projectRoot) {
  const root = path.resolve(projectRoot || process.cwd());
  return createServer((request, response) => {
    const method = request.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      send(response, method, 405, 'text/plain; charset=utf-8', 'Method not allowed');
      return;
    }
    const expectedHost = '127.0.0.1:' + request.socket.localPort;
    if (String(request.headers.host || '').toLowerCase() !== expectedHost) {
      send(response, method, 421, 'text/plain; charset=utf-8', 'Use the local FORGE address printed in the terminal.');
      return;
    }
    if (request.headers.origin) {
      try {
        const origin = new URL(request.headers.origin);
        if (origin.hostname !== '127.0.0.1' || origin.port !== String(request.socket.localPort)) {
          send(response, method, 403, 'text/plain; charset=utf-8', 'Cross-origin requests are not allowed.');
          return;
        }
      } catch {
        send(response, method, 403, 'text/plain; charset=utf-8', 'Invalid request origin.');
        return;
      }
    }
    let requestUrl;
    try {
      requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
    } catch {
      send(response, method, 400, 'text/plain; charset=utf-8', 'Invalid request path.');
      return;
    }
    const pathname = requestUrl.pathname;
    if (pathname === '/api/policy/evaluate') {
      try {
        const tool = requestUrl.searchParams.get('tool') || '';
        if (tool.length > 128) throw new Error('tool identifier must be no longer than 128 characters');
        const policyFile = path.join(root, '.forge', 'policy.json');
        let policy = createDefaultPolicy();
        try {
          policy = normalizePolicy(JSON.parse(readBoundedFile(policyFile, 64 * 1024)));
        } catch (cause) {
          if (!cause || cause.code !== 'ENOENT') throw cause;
        }
        const decision = evaluateToolPolicy(policy, tool);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          tool, ...decision, readOnly: true,
        }));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: cause instanceof Error ? cause.message : String(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/overview') {
      send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(getGuiOverview(root)));
      return;
    }
    if (pathname === '/api/plan') {
      try {
        const profile = requestUrl.searchParams.get('profile') || 'standard';
        const timeoutText = requestUrl.searchParams.get('timeout') || '120';
        if (!/^[0-9]+$/.test(timeoutText) || Number(timeoutText) < 1 || Number(timeoutText) > 1800) {
          throw new Error('timeout must be an integer between 1 and 1800 seconds');
        }
        const timeoutSeconds = Number(timeoutText);
        const retriesText = requestUrl.searchParams.get('retries') || '0';
        if (!/^[0-9]+$/.test(retriesText) || Number(retriesText) > 3) {
          throw new Error('retries must be an integer between 0 and 3');
        }
        const retries = Number(retriesText);
        const plan = createVerificationPlan(root, { profile });
        let steps = plan.steps;
        let selectedChecks = null;
        const onlyText = requestUrl.searchParams.get('only');
        if (onlyText !== null) {
          if (!onlyText.trim()) throw new Error('selected checks must not be empty');
          selectedChecks = [...new Set(onlyText.split(',').map((name) => name.trim()))];
          if (selectedChecks.some((name) => !name)) throw new Error('selected checks contain an empty name');
          const available = new Set(plan.steps.map((step) => step.name));
          const unknown = selectedChecks.filter((name) => !available.has(name));
          if (unknown.length) throw new Error('unknown check(s): ' + unknown.join(', ') + '. Available: ' + [...available].join(', '));
          const selected = new Set(selectedChecks);
          steps = plan.steps.filter((step) => selected.has(step.name));
        }
        const executeArgs = ['forge', 'verify', '.', '--profile', profile];
        if (timeoutSeconds !== 120) executeArgs.push('--timeout', String(timeoutSeconds));
        if (retries > 0) executeArgs.push('--retries', String(retries));
        if (selectedChecks) executeArgs.push('--only', selectedChecks.join(','));
        const payload = {
          project: root,
          profile: plan.profile,
          dryRun: true,
          timeoutSeconds,
          timeoutMs: timeoutSeconds * 1000,
          retries,
          selectedChecks,
          selectionMode: selectedChecks ? 'manual' : null,
          executeCommand: executeArgs.join(' '),
          checks: steps.map(({ adapter, name, command, args, timeoutMs: stepTimeout }) => ({
            adapter, name, command, args, timeoutMs: timeoutSeconds * 1000 || stepTimeout || 120000, retryBudget: retries,
          })),
        };
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(payload));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: cause instanceof Error ? cause.message : String(cause),
        }));
      }
      return;
    }
    const file = FILES.get(pathname);
    if (!file) {
      send(response, method, 404, 'text/plain; charset=utf-8', 'Not found');
      return;
    }
    try {
      send(response, method, 200, file[1], readFileSync(path.join(GUI_ROOT, file[0])));
    } catch {
      send(response, method, 500, 'text/plain; charset=utf-8', 'FORGE dashboard assets are unavailable.');
    }
  });
}

export async function startGui({ projectRoot, port = 4820, stdout = process.stdout } = {}) {
  const selectedPort = port === undefined || port === true ? 4820 : Number(port);
  if (!Number.isInteger(selectedPort) || selectedPort < 0 || selectedPort > 65535) {
    throw new Error('--port must be an integer from 0 to 65535');
  }
  const server = createGuiServer(projectRoot);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(selectedPort, '127.0.0.1', resolve);
  });
  const address = server.address();
  const url = 'http://127.0.0.1:' + address.port + '/';
  stdout.write('FORGE Control Center: ' + url + '\n');
  stdout.write('Read-only local dashboard · bound to 127.0.0.1 · press Ctrl+C to stop\n');
  return { server, url, port: address.port };
}
