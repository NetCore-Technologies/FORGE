import { spawnSync } from 'node:child_process';
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startGui } from './gui.js';

const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const VERSION = PACKAGE.version;
const MIN_NODE = [22, 14, 0];
const CHECKS = ['lint', 'typecheck', 'test', 'build'];
const TOOL_NAME = /^[a-z0-9][a-z0-9._:-]{0,127}$/;
const MAX_HOOK_BYTES = 5 * 1024 * 1024;
const EVENT_FILE = path.join('.forge', 'events.jsonl');

const HELP = `FORGE ${VERSION} — local-first developer workbench

Usage:
  forge <command> [options]

Core commands:
  init [directory]             Create local FORGE configuration and policy
  doctor [--json]              Inspect the runtime and project environment
  inspect [directory] [--json] Audit repository readiness without running project code
  gui [directory] [--port N]   Start the read-only local Control Center
  verify [directory] [--json]  Run supported project quality scripts
  trace list [--limit N]       Inspect recent execution evidence

Security and integrations:
  guard check --tool NAME      Evaluate a tool against the local policy
  guard allow NAME             Explicitly allow a tool
  guard deny NAME              Explicitly deny a tool (deny always wins)
  guard policy show            Display the active policy
  hooks verify FILE            Verify a webhook payload signature
    --signature VALUE          Signature header value (sha256=<hex> or hex)
    --secret-env NAME          Environment variable containing the HMAC secret

Options:
  --project DIR                Select a project directory
  --json                       Print machine-readable JSON
  --limit N                    Limit trace output (default: 20, maximum: 500)
  --port N                     Local GUI port (default: 4820; 0 selects a free port)
  --force                      Replace files created by forge init
  -h, --help                   Show this help
  -v, --version                Show the installed version

Examples:
  forge init
  forge doctor
  forge verify .
  forge guard check --tool filesystem.read
  forge guard allow filesystem.read
  forge trace list --limit 10
  FORGE_WEBHOOK_SECRET='...' forge hooks verify event.json --secret-env FORGE_WEBHOOK_SECRET --signature 'sha256=...'

`;

function parseArgs(argv) {
  const positionals = [];
  const flags = Object.create(null);
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const equalAt = token.indexOf('=');
    if (equalAt !== -1) {
      flags[token.slice(2, equalAt)] = token.slice(equalAt + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('-')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positionals, flags };
}

function writeJson(io, value) {
  io.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function error(io, message) {
  io.stderr.write(`forge: ${message}\n`);
}

function resolveProject(cwd, requested) {
  const target = path.resolve(cwd, requested || '.');
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new Error(`project directory does not exist: ${target}`);
  }
  return target;
}

function readJson(file, description) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (cause) {
    throw new Error(`${description} is not valid JSON (${cause.message})`);
  }
}

function writeJsonAtomic(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(temporary, file);
}

function defaultPolicy() {
  return { version: 1, default: 'deny', allow: [], deny: [] };
}

function readPolicy(projectRoot) {
  const file = path.join(projectRoot, '.forge', 'policy.json');
  if (!existsSync(file)) return defaultPolicy();
  const policy = readJson(file, '.forge/policy.json');
  if (!policy || policy.version !== 1 || !['allow', 'deny'].includes(policy.default)) {
    throw new Error('policy must use version 1 and a default of "allow" or "deny"');
  }
  for (const key of ['allow', 'deny']) {
    if (!Array.isArray(policy[key]) || policy[key].some((name) => typeof name !== 'string' || !TOOL_NAME.test(name))) {
      throw new Error(`policy ${key} must be an array of valid tool names`);
    }
    policy[key] = [...new Set(policy[key])];
  }
  return policy;
}

function recordEvent(projectRoot, event) {
  const directory = path.join(projectRoot, '.forge');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const record = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: os.platform(),
    node: process.versions.node,
    ...event,
  };
  appendFileSync(path.join(projectRoot, EVENT_FILE), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

function detectPackageManager(projectRoot, packageJson) {
  const declared = typeof packageJson.packageManager === 'string'
    ? packageJson.packageManager.split('@')[0]
    : null;
  if (declared && ['npm', 'pnpm', 'yarn', 'bun'].includes(declared)) return declared;
  if (existsSync(path.join(projectRoot, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(path.join(projectRoot, 'yarn.lock'))) return 'yarn';
  if (existsSync(path.join(projectRoot, 'bun.lock')) || existsSync(path.join(projectRoot, 'bun.lockb'))) return 'bun';
  return 'npm';
}

function managerCommand(manager) {
  if (process.platform === 'win32') return `${manager}.cmd`;
  return manager;
}

function runScript(manager, script, projectRoot, capture) {
  const args = manager === 'npm'
    ? ['run', script]
    : manager === 'yarn'
      ? ['run', script]
      : ['run', script];
  const result = spawnSync(managerCommand(manager), args, {
    cwd: projectRoot,
    env: process.env,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
    timeout: 120_000,
    maxBuffer: 2 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  return {
    name: script,
    status: result.error ? 'error' : result.status === 0 ? 'passed' : 'failed',
    exitCode: typeof result.status === 'number' ? result.status : null,
    signal: result.signal || null,
    durationMs: Number(result.durationMs) || undefined,
    error: result.error?.message,
    output: capture ? `${result.stdout || ''}${result.stderr || ''}`.slice(-4000) : undefined,
  };
}

function parseNodeVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
  return match ? match.slice(1).map(Number) : [0, 0, 0];
}

function versionAtLeast(actual, minimum) {
  for (let i = 0; i < 3; i += 1) {
    if (actual[i] > minimum[i]) return true;
    if (actual[i] < minimum[i]) return false;
  }
  return true;
}

function runDoctor(projectRoot, flags, io, env = process.env, nodeVersion = process.versions.node) {
  const checks = [];
  const nodeOk = versionAtLeast(parseNodeVersion(nodeVersion), MIN_NODE);
  checks.push({ name: 'Node.js', status: nodeOk ? 'ok' : 'unsupported', detail: `v${nodeVersion}; requires >=22.14.0` });

  const git = spawnSync(managerCommand('git'), ['--version'], { cwd: projectRoot, encoding: 'utf8', stdio: 'pipe', shell: process.platform === 'win32' });
  checks.push({ name: 'Git', status: git.status === 0 ? 'ok' : 'missing', detail: git.status === 0 ? git.stdout.trim() : 'Git was not found on PATH' });

  const projectTypes = [];
  for (const [file, label] of [
    ['package.json', 'Node.js'], ['pyproject.toml', 'Python'], ['go.mod', 'Go'],
    ['Cargo.toml', 'Rust'], ['pom.xml', 'Java/Maven'], ['Gemfile', 'Ruby'],
  ]) {
    if (existsSync(path.join(projectRoot, file))) projectTypes.push(label);
  }
  checks.push({ name: 'Project', status: projectTypes.length ? 'ok' : 'unknown', detail: projectTypes.length ? projectTypes.join(', ') : 'No supported project manifest detected' });

  const configFile = path.join(projectRoot, '.forge', 'config.json');
  if (existsSync(configFile)) {
    try {
      const config = readJson(configFile, '.forge/config.json');
      checks.push({ name: 'FORGE configuration', status: config.version === 1 ? 'ok' : 'invalid', detail: config.version === 1 ? 'Version 1 configuration loaded' : 'Unsupported configuration version' });
    } catch (cause) {
      checks.push({ name: 'FORGE configuration', status: 'invalid', detail: cause.message });
    }
  } else {
    checks.push({ name: 'FORGE configuration', status: 'not-initialised', detail: 'Run forge init to create a local workspace' });
  }

  try {
    readPolicy(projectRoot);
    checks.push({ name: 'Tool policy', status: 'ok', detail: existsSync(path.join(projectRoot, '.forge', 'policy.json')) ? 'Policy is valid' : 'Implicit default-deny policy is active' });
  } catch (cause) {
    checks.push({ name: 'Tool policy', status: 'invalid', detail: cause.message });
  }

  const result = {
    command: 'doctor',
    version: VERSION,
    runtime: { node: nodeVersion, platform: process.platform, architecture: process.arch },
    project: projectRoot,
    checks,
    ok: nodeOk && !checks.some((check) => check.status === 'invalid'),
  };
  if (flags.json) writeJson(io, result);
  else {
    io.stdout.write(`FORGE doctor · ${projectRoot}\n`);
    for (const check of checks) io.stdout.write(`  ${check.status.padEnd(16)} ${check.name} — ${check.detail}\n`);
    io.stdout.write(`\n${result.ok ? 'Environment looks usable.' : 'Environment needs attention.'}\n`);
  }
  return result.ok ? 0 : 1;
}

function runInit(projectRoot, flags, io) {
  const forgeDirectory = path.join(projectRoot, '.forge');
  const configFile = path.join(forgeDirectory, 'config.json');
  const policyFile = path.join(forgeDirectory, 'policy.json');
  const force = Boolean(flags.force);
  if (!force && (existsSync(configFile) || existsSync(policyFile))) {
    throw new Error('FORGE is already initialised here; use --force to replace its configuration and policy');
  }
  mkdirSync(forgeDirectory, { recursive: true, mode: 0o700 });
  writeJsonAtomic(configFile, { version: 1, project: path.basename(projectRoot), createdAt: new Date().toISOString(), evidenceFile: EVENT_FILE });
  writeJsonAtomic(policyFile, defaultPolicy());
  const eventFile = path.join(projectRoot, EVENT_FILE);
  if (!existsSync(eventFile)) writeFileSync(eventFile, '', { mode: 0o600, flag: 'wx' });
  io.stdout.write(`Initialised FORGE in ${forgeDirectory}\n`);
  io.stdout.write('Tool access defaults to deny. Explicitly allow only the tools your workflow needs.\n');
  return 0;
}

function runVerify(projectRoot, flags, io) {
  const manifestFile = path.join(projectRoot, 'package.json');
  if (!existsSync(manifestFile)) throw new Error('no package.json found; Node.js project verification is the first supported adapter');
  const manifest = readJson(manifestFile, 'package.json');
  if (!manifest.scripts || typeof manifest.scripts !== 'object') throw new Error('package.json does not define a scripts object');
  const selected = CHECKS.filter((name) => typeof manifest.scripts[name] === 'string' && manifest.scripts[name].trim());
  if (!selected.length) throw new Error(`no supported scripts found; add one or more of: ${CHECKS.join(', ')}`);
  const manager = detectPackageManager(projectRoot, manifest);
  const checks = [];
  const started = Date.now();
  for (const name of selected) {
    io.stdout.write(flags.json ? '' : `\n→ ${manager} run ${name}\n`);
    const outcome = runScript(manager, name, projectRoot, Boolean(flags.json));
    checks.push(outcome);
    if (!flags.json && outcome.status !== 'passed') io.stderr.write(`\nforge: ${name} ${outcome.status}\n`);
  }
  const passed = checks.every((check) => check.status === 'passed');
  const result = {
    command: 'verify',
    project: projectRoot,
    packageManager: manager,
    status: passed ? 'passed' : 'failed',
    durationMs: Date.now() - started,
    checks: checks.map(({ output, ...check }) => check),
  };
  recordEvent(projectRoot, { type: 'verification', status: result.status, checks: checks.map(({ name, status, exitCode }) => ({ name, status, exitCode })) });
  if (flags.json) writeJson(io, result);
  else io.stdout.write(`\n${passed ? '✓' : '✗'} Verification ${result.status} · ${checks.filter((check) => check.status === 'passed').length}/${checks.length} checks passed\n`);
  return passed ? 0 : 1;
}

function listTraces(projectRoot, flags, io) {
  const eventFile = path.join(projectRoot, EVENT_FILE);
  const limitValue = Number(flags.limit ?? 20);
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 500) throw new Error('--limit must be an integer between 1 and 500');
  let events = [];
  if (existsSync(eventFile)) {
    const lines = readFileSync(eventFile, 'utf8').split(/\r?\n/).filter(Boolean);
    events = lines.map((line, index) => {
      try { return JSON.parse(line); }
      catch { throw new Error(`execution evidence contains invalid JSON on line ${index + 1}`); }
    });
  }
  const selected = events.slice(-limitValue).reverse();
  if (flags.json) writeJson(io, { command: 'trace list', project: projectRoot, count: selected.length, events: selected });
  else if (!selected.length) io.stdout.write('No execution evidence yet. Run forge verify or a guard check first.\n');
  else {
    io.stdout.write(`Recent FORGE events · ${selected.length}\n`);
    for (const event of selected) io.stdout.write(`${event.timestamp}  ${String(event.status || 'info').padEnd(8)} ${event.type || 'event'}  ${event.id}\n`);
  }
  return 0;
}

function mutatePolicy(projectRoot, action, name, io) {
  if (!name || !TOOL_NAME.test(name)) throw new Error('provide a valid tool name (letters, numbers, dot, underscore, colon or hyphen)');
  const policy = readPolicy(projectRoot);
  if (action === 'allow') {
    policy.deny = policy.deny.filter((item) => item !== name);
    if (!policy.allow.includes(name)) policy.allow.push(name);
  } else {
    policy.allow = policy.allow.filter((item) => item !== name);
    if (!policy.deny.includes(name)) policy.deny.push(name);
  }
  policy.allow.sort();
  policy.deny.sort();
  writeJsonAtomic(path.join(projectRoot, '.forge', 'policy.json'), policy);
  recordEvent(projectRoot, { type: 'policy-update', status: 'updated', action, tool: name });
  io.stdout.write(`Tool ${name} is now explicitly ${action === 'allow' ? 'allowed' : 'denied'}.\n`);
  return 0;
}

function runGuard(positionals, flags, projectRoot, io) {
  const subcommand = positionals.shift();
  if (subcommand === 'policy' && positionals.shift() === 'show') {
    const policy = readPolicy(projectRoot);
    writeJson(io, policy);
    return 0;
  }
  if (subcommand === 'allow' || subcommand === 'deny') {
    const name = positionals.shift() || flags.tool;
    return mutatePolicy(projectRoot, subcommand, name, io);
  }
  if (subcommand === 'check') {
    const name = flags.tool || positionals.shift();
    if (!name || !TOOL_NAME.test(name)) throw new Error('usage: forge guard check --tool <name>');
    const policy = readPolicy(projectRoot);
    const allowed = policy.deny.includes(name) ? false : policy.allow.includes(name) ? true : policy.default === 'allow';
    const result = { command: 'guard check', tool: name, decision: allowed ? 'allow' : 'deny', reason: policy.deny.includes(name) ? 'explicit-deny' : policy.allow.includes(name) ? 'explicit-allow' : `default-${policy.default}` };
    recordEvent(projectRoot, { type: 'guard-decision', status: result.decision, tool: name, reason: result.reason });
    if (flags.json) writeJson(io, result);
    else io.stdout.write(`${result.decision === 'allow' ? 'ALLOW' : 'DENY'} ${name} (${result.reason})\n`);
    return allowed ? 0 : 1;
  }
  throw new Error('usage: forge guard <check|allow|deny|policy show>');
}

function verifyHook(positionals, flags, projectRoot, io, env = process.env) {
  const fileArgument = positionals.shift();
  const secretName = flags['secret-env'];
  const signature = flags.signature;
  if (!fileArgument || typeof secretName !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(secretName) || typeof signature !== 'string') {
    throw new Error('usage: forge hooks verify FILE --secret-env ENV_NAME --signature sha256=<hex>');
  }
  const secret = env[secretName];
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 16) throw new Error(`environment variable ${secretName} must contain a webhook secret of at least 16 bytes`);
  const file = path.resolve(projectRoot, fileArgument);
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`payload file not found: ${file}`);
  if (statSync(file).size > MAX_HOOK_BYTES) throw new Error(`payload exceeds the ${MAX_HOOK_BYTES} byte safety limit`);
  const suppliedHex = signature.startsWith('sha256=') ? signature.slice(7) : signature;
  if (!/^[a-fA-F0-9]{64}$/.test(suppliedHex)) throw new Error('signature must be a SHA-256 HMAC hex digest');
  const payload = readFileSync(file);
  const expected = createHmac('sha256', secret).update(payload).digest();
  const supplied = Buffer.from(suppliedHex, 'hex');
  const valid = supplied.length === expected.length && timingSafeEqual(supplied, expected);
  recordEvent(projectRoot, { type: 'webhook-signature', status: valid ? 'valid' : 'invalid', payloadBytes: payload.length });
  if (flags.json) writeJson(io, { command: 'hooks verify', valid, algorithm: 'hmac-sha256', payloadBytes: payload.length });
  else io.stdout.write(`${valid ? 'VALID' : 'INVALID'} webhook signature (HMAC-SHA256)\n`);
  return valid ? 0 : 1;
}


function runInspect(projectRoot, flags, io) {
  const checks = [];
  const add = (name, status, detail, targetPath) => checks.push({ name, status, detail, ...(targetPath ? { path: targetPath } : {}) });
  const checkPath = (name, relativePath, kind = 'file') => {
    const target = path.join(projectRoot, relativePath);
    let present = false;
    try {
      const stat = statSync(target);
      present = kind === 'directory' ? stat.isDirectory() : stat.isFile();
    } catch {
      present = false;
    }
    add(name, present ? 'pass' : 'warn', present ? 'Found' : `Missing recommended ${kind}`, relativePath);
  };

  checkPath('Project README', 'README.md');
  checkPath('Open-source licence', 'LICENSE');
  checkPath('Security policy', 'SECURITY.md');
  checkPath('Contribution guide', 'CONTRIBUTING.md');
  checkPath('Community code of conduct', 'CODE_OF_CONDUCT.md');
  checkPath('Accessibility statement', 'ACCESSIBILITY.md');
  checkPath('Documentation', 'docs', 'directory');
  checkPath('Issue templates', '.github/ISSUE_TEMPLATE', 'directory');
  checkPath('Pull request template', '.github/PULL_REQUEST_TEMPLATE.md');

  const workflowDirectory = path.join(projectRoot, '.github', 'workflows');
  let workflowCount = 0;
  try {
    workflowCount = readdirSync(workflowDirectory).filter((name) => name.endsWith('.yml') || name.endsWith('.yaml')).length;
  } catch {
    workflowCount = 0;
  }
  add('GitHub Actions automation', workflowCount > 0 ? 'pass' : 'warn',
    workflowCount > 0 ? `${workflowCount} workflow file(s)` : 'No GitHub Actions workflows found',
    '.github/workflows');

  const packageFile = path.join(projectRoot, 'package.json');
  if (existsSync(packageFile)) {
    try {
      const manifest = readJson(packageFile, 'package.json');
      add('Package manifest', 'pass', 'Valid package.json', 'package.json');
      for (const [name, value] of [
        ['Package name', manifest.name],
        ['Package version', manifest.version],
        ['Package description', manifest.description],
        ['Package licence metadata', manifest.license],
      ]) {
        add(name, typeof value === 'string' && value.trim() ? 'pass' : 'warn',
          typeof value === 'string' && value.trim() ? value : 'Missing recommended package metadata',
          'package.json');
      }
      const binConfigured = typeof manifest.bin === 'string'
        ? Boolean(manifest.bin.trim())
        : Boolean(manifest.bin && Object.keys(manifest.bin).length
          && Object.values(manifest.bin).every((value) => typeof value === 'string' && value.trim()));
      add('CLI executable metadata', binConfigured ? 'pass' : 'warn',
        binConfigured ? 'A bin entry is configured' : 'No executable bin entry declared',
        'package.json');
      const hasScripts = manifest.scripts && Object.keys(manifest.scripts).length > 0;
      add('Project scripts', hasScripts ? 'pass' : 'warn',
        hasScripts ? `${Object.keys(manifest.scripts).length} script(s) declared` : 'No package scripts declared',
        'package.json');
      checkPath('Dependency lockfile', 'package-lock.json');
    } catch (cause) {
      add('Package manifest', 'fail', cause.message, 'package.json');
    }
  } else {
    add('Package manifest', 'warn', 'No Node.js package.json found; package checks skipped', 'package.json');
  }

  if (existsSync(path.join(projectRoot, 'Website'))) {
    for (const page of ['index.html', 'docs.html', 'security.html', 'roadmap.html', 'community.html']) {
      checkPath(`Website page: ${page}`, path.join('Website', page));
    }
  }

  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: projectRoot, encoding: 'utf8', stdio: 'pipe',
  });
  if (git.status === 0) {
    const status = spawnSync('git', ['status', '--short'], {
      cwd: projectRoot, encoding: 'utf8', stdio: 'pipe',
    });
    add('Git repository', 'pass', git.stdout.trim() || 'Repository detected');
    add('Working tree', status.status === 0 && !status.stdout.trim() ? 'pass' : 'warn',
      status.status === 0 ? (status.stdout.trim() ? 'Uncommitted changes are present' : 'Working tree is clean') : 'Could not read Git status');
  } else {
    add('Git repository', 'warn', 'Directory is not inside a Git working tree');
  }

  const summary = checks.reduce((total, check) => {
    total[check.status] += 1;
    return total;
  }, { pass: 0, warn: 0, fail: 0 });
  const result = {
    command: 'inspect',
    project: projectRoot,
    status: summary.fail ? 'failed' : summary.warn ? 'needs-attention' : 'ready',
    summary,
    checks,
  };
  if (flags.json) {
    writeJson(io, result);
  } else {
    io.stdout.write(`FORGE repository inspection · ${projectRoot}\n\n`);
    for (const check of checks) {
      const marker = check.status === 'pass' ? '✓' : check.status === 'warn' ? '!' : '✗';
      io.stdout.write(`  ${marker} ${check.name.padEnd(29)} ${check.detail}\n`);
    }
    io.stdout.write(`\n${summary.pass} passed · ${summary.warn} recommendations · ${summary.fail} errors\n`);
    if (summary.warn) io.stdout.write('Improve missing repository basics before promoting this project. See docs/GROWTH_PLAYBOOK.md.\n');
  }
  return summary.fail ? 1 : 0;
}

export async function main(argv = process.argv.slice(2), overrides = {}) {
  const io = {
    stdout: overrides.stdout || process.stdout,
    stderr: overrides.stderr || process.stderr,
  };
  const cwd = overrides.cwd || process.cwd();
  try {
    if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
      io.stdout.write(HELP);
      return 0;
    }
    if (argv.includes('--version') || argv.includes('-v')) {
      io.stdout.write(`${VERSION}\n`);
      return 0;
    }
    const { positionals, flags } = parseArgs(argv);
    const command = positionals.shift();
    const requestedProject = flags.project || (['init', 'verify', 'inspect', 'gui'].includes(command) ? positionals[0] : '.');
    const projectRoot = resolveProject(cwd, requestedProject);
    if (command === 'init') {
      if (positionals[0] && positionals[0] !== requestedProject) throw new Error('unexpected extra argument');
      return runInit(projectRoot, flags, io);
    }
    if (command === 'doctor') return runDoctor(projectRoot, flags, io, overrides.env || process.env, overrides.nodeVersion || process.versions.node);
    if (command === 'verify') return runVerify(projectRoot, flags, io);
    if (command === 'inspect') return runInspect(projectRoot, flags, io);
    if (command === 'gui') return await startGui({ projectRoot, port: flags.port, stdout: io.stdout });
    if (command === 'trace') {
      if (positionals.shift() !== 'list') throw new Error('usage: forge trace list [--limit N]');
      return listTraces(projectRoot, flags, io);
    }
    if (command === 'guard') return runGuard(positionals, flags, projectRoot, io);
    if (command === 'hooks') {
      if (positionals.shift() !== 'verify') throw new Error('usage: forge hooks verify FILE --secret-env ENV_NAME --signature sha256=<hex>');
      return verifyHook(positionals, flags, projectRoot, io, overrides.env || process.env);
    }
    throw new Error(`unknown command: ${command || ''}; run forge --help for usage`);
  } catch (cause) {
    error(io, cause instanceof Error ? cause.message : String(cause));
    return 2;
  }
}
