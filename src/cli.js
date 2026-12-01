import { spawnSync } from 'node:child_process';
import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { startGui, workspaceDirectoryListing, readWorkspaceTextFile, createTextDiff, saveWorkspaceTextFile, getLocalAiStatus } from './gui.js';
import { createGuiAuth } from './gui-auth.js';
import { createDefaultPolicy, evaluateToolPolicy, isToolName, isToolPattern, normalizePolicy } from './policy.js';
import { createVerificationPlan } from './verify.js';
import { discoverVerificationHooks } from './hooks.js';
import { createApprovalReceipt } from './approval.js';
import { runVerificationLifecycleAsync } from './lifecycle.js';
import { appendEvidence, pruneEvidence, readEvidence } from './evidence.js';
import { reserveWebhookDelivery } from './replay.js';
import { verifyContainerSignature } from './container-signature.js';
import { DEFAULT_REQUIRED_PLATFORMS, verifyContainerManifest } from './container-manifest.js';
import { inferExecutionPlan, runExecutionEngine, readExecutionTrace, createDeploymentPlan, buildReleaseCandidate, createReleaseCandidatePlan, listReleaseCandidates, verifyReleaseCandidate, compareExecutionTraces } from './engine/index.js';
import { draftLocalExecutionPlan } from './ai.js';
import { runLocalInference } from './inference.js';
import { evaluateLocalModel } from './evaluation.js';
import { createTaskRecommendations } from './recommendations.js';
import { readProductRoadmap } from './roadmap.js';
import { scanProjectLanguages } from './language-report.js';
import { listExecutionProfiles, getExecutionProfile, saveExecutionProfile, deleteExecutionProfile } from './profiles.js';
import { serializeExecutionPlan, serializeExecutionTrace } from './exports.js';
import { getProjectResourceBudget } from './resource-budget.js';
import { getProjectEnvironmentAllowlist, normalizeEnvironmentAllowlist } from './execution-environment.js';
import { applyVerificationManifest } from './engine/manifest.js';
import { selectVerificationSteps } from './verification-manifest.js';
import { checkForUpdates, applyUpdate } from './update.js';

const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const VERSION = PACKAGE.version;
const MIN_NODE = [22, 14, 0];
const MAX_HOOK_BYTES = 5 * 1024 * 1024;
const EVENT_FILE = path.join('.forge', 'events.jsonl');

const HELP = `FORGE ${VERSION} — local-first developer workbench

Usage:
  forge <command> [options]

Core commands:
  roadmap [--search TEXT] [--status all|complete|planned] [--domain 1..20] [--limit N] [--json]
                               Search the canonical 1,000-feature product roadmap
  init [directory]             Create local FORGE configuration and policy
  doctor [--json]              Inspect the runtime and project environment
  languages [directory] [--json] Report source-language percentages and verification adapter coverage
  backends [directory] [--profile quick|standard|release] [--json]
                               List project-detected verification adapters and exact checks
  profiles list [directory]    List saved workspace execution profiles
  profiles save NAME [directory] [--profile quick|standard|release] [--concurrency 1..8] [--only CHECK,...]
                               Save a named pack of discovered checks
  profiles run NAME [directory] [--approve]  Execute a saved profile and write an approved trace
  profiles delete NAME [directory]  Delete a saved profile
  export plan [directory]      Export the inferred execution plan as JSON
  export trace ID [directory]  Export a redacted execution result (--format json|csv|junit)
    --output FILE              Write the export atomically instead of standard output
  config show                  Display local FORGE configuration
  config set KEY VALUE         Update a validated configuration setting
  config migrate [--json]      Upgrade local configuration schema
  inspect [directory] [--deep] [--json]
                               Audit repository readiness and security posture
  files list [directory]       Browse safe workspace folders and files
  files read PATH              Read a bounded UTF-8 project file
  files preview PATH --content-file FILE
                               Preview an edit without changing the project
  files write PATH --content-file FILE --expected-sha HASH --apply
                               Save a reviewed edit after hash and confirmation checks
  credentials list             List encrypted credential metadata
  credentials add LABEL        Add or update an encrypted credential (hidden prompts)
  credentials reveal ID        Reveal one credential after owner re-authentication
  credentials delete ID        Delete a credential after typed confirmation
  gui [directory] [--port N]   Start the local Control Center and verification runner
  update [--check] [--yes] [--json]  Update FORGE using the detected installation source
  verify [directory] [--profile quick|standard|release] [--only CHECK[,CHECK...]] [--failed-only] [--timeout SECONDS] [--retries N] [--concurrency 1..8] [--retry-budget CHECK=N[,CHECK=N...]] [--approve] [--junit FILE] [--stream-json] [--json]
                               Run selected checks with bounded timeouts, retries and limited parallel workers
  recommend [directory] [--json]\n                               Suggest context-aware next steps from local project signals\n  ai infer --model MODEL --prompt TEXT [--system TEXT] [--timeout SECONDS] [--json]\n                               Run a bounded local Ollama inference request\n  ai evaluate --model MODEL --cases FILE [--minimum-score 0..100] [--concurrency 1..4] [--json]\n                               Benchmark a JSON dataset and enforce a local quality threshold\n  ai plan --model MODEL --goal TEXT [--profile quick|standard|release] [--json]\n                               Draft a human-reviewed local plan; never executes\n  trace list [options]         Filter and export local execution evidence
  trace prune [--keep N]       Retain the newest N evidence events (default: config)
  engine plan [directory]     Infer the project workflow (--concurrency 1..8)
  engine run [directory] [--approve] Execute, evaluate and trace checks (--concurrency 1..8)
  engine trace ID             Inspect a complete execution trace
  engine evaluate ID          Read the recorded quality-gate evaluation
  engine deploy --dry-run     Inspect release and signed APT publication readiness
  engine package --confirm    Build a verified local unsigned release candidate
  engine candidates           List local candidate manifests and SHA-256 hashes
  engine verify-candidate ID  Re-hash and validate candidate artifacts, SBOM and provenance
  engine compare BASELINE CANDIDATE Compare runs with configurable regression budgets
    --max-regressions N       Allowed check regressions (default: 0)
    --max-score-drop N        Allowed quality-score drop in points (default: 0)
    --max-runtime-increase-percent N  Allowed runtime increase (default: 100%)
    --type TYPE                Filter by event type
    --status STATUS            Filter by event outcome
    --since ISO                Include events at or after an ISO timestamp
    --correlation-id ID        Filter a related execution
    --format table|json|csv    Select output format (default: table)

Security and integrations:
  guard check --tool NAME      Evaluate a tool against the local policy
  guard explain --tool NAME    Explain the matched rule and decision
  guard allow NAME             Explicitly allow a tool
  guard deny NAME              Explicitly deny a tool (deny always wins)
  guard policy show            Display the active policy
  container verify IMAGE@DIGEST --identity URL
  container manifest verify IMAGE@DIGEST [--platforms OS/ARCH,...]
                               Verify an immutable FORGE image with Sigstore/Cosign
  hooks verify FILE            Verify a webhook payload signature
    --signature VALUE          Signature header value (sha256=<hex> or hex)
    --secret-env NAME          Environment variable containing the HMAC secret
    --timestamp SECONDS        Sign and validate a Unix timestamp; enables replay protection
    --tolerance-seconds N      Allowed timestamp clock drift (default: 300, maximum: 86400)

Options:
  --project DIR                Select a project directory
  --json                       Print machine-readable JSON
  --timeout SECONDS            Bound each verification step (default: 120; maximum: 1800)
  --retries N                  Default transient process-start retry budget (0–3)
  --concurrency N              Maximum concurrent checks (1–8; default: 1)
  --approve                     Record explicit manual approval for a protected workspace run
  --retry-budget CHECK=N,...   Override retry count for named checks (0–3 each)
  --stream-json                Emit structured verification events as JSON Lines
  --only CHECK[,CHECK...]      Run only named checks from the generated plan
  --failed-only                Rerun only failed/error checks from the latest verification
  --limit N                    Limit trace output (default: 20, maximum: 500)
  --port N                     Local GUI port (default: 4820; 0 selects a free port)
  --force                      Replace files created by forge init
  -h, --help                   Show this help
  -v, --version                Show the installed version

Examples:
  forge init
  forge doctor
  forge update --check
  forge update --yes
  forge verify . --only node:lint,node:test --timeout 300 --junit .forge/reports/verification.xml
  forge verify . --failed-only --dry-run
  forge verify . --retries 2
  forge verify . --retry-budget node:lint=2,node:test=1
  forge verify . --stream-json
  forge guard check --tool filesystem.read
  forge guard allow filesystem.read
  forge trace list --limit 10
  forge container verify ghcr.io/netcore-technologies/forge@sha256:<digest> --identity <workflow-identity>
  forge container manifest verify ghcr.io/netcore-technologies/forge@sha256:<digest> --platforms linux/amd64,linux/arm64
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
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const info = fstatSync(descriptor);
    if (!info.isFile()) throw new Error('input must be a regular file');
    if (info.size > 1024 * 1024) throw new Error('input exceeds the 1 MiB JSON safety limit');
    return JSON.parse(readFileSync(descriptor, 'utf8'));
  } catch (cause) {
    throw new Error(`${description} could not be read safely as JSON (${cause.message})`);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function writeJsonAtomic(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(temporary, file);
}
function writeTextAtomic(file, value) {
  const directory = path.dirname(file);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    const existing = lstatSync(file);
    if (existing.isSymbolicLink()) throw new Error('report destination must not be a symbolic link');
    if (!existing.isFile()) throw new Error('report destination must be a regular file');
  } catch (cause) {
    if (cause.code !== 'ENOENT') throw cause;
  }
  const temporary = file + '.' + process.pid + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, value, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* temporary file may not have been created */ }
    throw cause;
  }
}

function xmlEscape(value) {
  const replacements = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
  return String(value ?? '').replace(/[&<>\"']/g, (character) => replacements[character]);
}

function renderJUnitReport(checks, profile, startedAt) {
  const failures = checks.filter((check) => check.status === 'failed').length;
  const errors = checks.filter((check) => check.status === 'error').length;
  const skipped = checks.filter((check) => check.status === 'skipped' || check.status === 'cancelled').length;
  const duration = checks.reduce((total, check) => total + check.durationMs, 0) / 1000;
  const cases = checks.map((check) => {
    const identity = 'classname="' + xmlEscape(check.name.split(':')[0]) + '" name="' + xmlEscape(check.name)
      + '" time="' + (check.durationMs / 1000).toFixed(3) + '"';
    if (check.status === 'failed') return '  <testcase ' + identity + '><failure message="exit code '
      + xmlEscape(check.exitCode) + '" type="verification-failure">Verification check failed.</failure></testcase>';
    if (check.status === 'error') return '  <testcase ' + identity + '><error message="'
      + xmlEscape(check.error || 'process error') + '" type="verification-error">The verification process could not complete.</error></testcase>';
    if (check.status === 'skipped' || check.status === 'cancelled') return '  <testcase ' + identity + '><skipped message="' + xmlEscape(check.error || check.status) + '"/></testcase>';
    return '  <testcase ' + identity + '/>';
  }).join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<testsuite name="FORGE verification (' + xmlEscape(profile) + ')" tests="' + checks.length + '" failures="'
      + failures + '" errors="' + errors + '" skipped="' + skipped + '" time="' + duration.toFixed(3)
      + '" timestamp="' + new Date(startedAt).toISOString() + '">',
    cases,
    '</testsuite>',
    '',
  ].join('\n');
}

function readPolicy(projectRoot) {
  const file = path.join(projectRoot, '.forge', 'policy.json');
  if (!existsSync(file)) return createDefaultPolicy();
  return normalizePolicy(readJson(file, '.forge/policy.json'));
}

function recordEvent(projectRoot, event) {
  const record = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: os.platform(),
    node: process.versions.node,
    correlationId: typeof event.correlationId === 'string' ? event.correlationId : randomUUID(),
    ...event,
  };
  let maxRecords = 5000;
  const configFile = path.join(projectRoot, '.forge', 'config.json');
  try {
    const config = readJson(configFile, '.forge/config.json');
    const configured = config.version === 2 ? config.retention?.maxEvents : undefined;
    if (Number.isSafeInteger(configured) && configured >= 1 && configured <= 50000) maxRecords = configured;
  } catch { /* Evidence retention remains bounded by the safe default for invalid or absent config. */ }
  appendEvidence(projectRoot, record, { maxRecords });
}

function managerCommand(manager) {
  if (process.platform === 'win32') return `${manager}.cmd`;
  return manager;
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

  const toolchains = [];
  const probes = [
    { name: 'Python', commands: process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'], args: ['--version'] },
    { name: 'Go', commands: ['go'], args: ['version'] },
    { name: 'Rust', commands: ['cargo'], args: ['--version'] },
    { name: 'Java JDK', commands: ['javac'], args: ['--version'] },
    { name: 'TypeScript', commands: ['tsc'], args: ['--version'] },
    { name: 'Ruby', commands: ['ruby'], args: ['--version'] },
    { name: 'PHP', commands: ['php'], args: ['--version'] },
    { name: 'C/C++', commands: ['cc', 'gcc', 'clang', 'c++', 'g++'], args: ['--version'] },
    { name: 'Swift', commands: ['swift'], args: ['--version'] },
    { name: 'Kotlin', commands: ['kotlinc'], args: ['-version'] },
    { name: 'Docker', commands: ['docker'], args: ['--version'] },
  ];
  for (const probe of probes) {
    let detail = 'Not found on PATH';
    let available = false;
    for (const command of probe.commands) {
      const detected = spawnSync(command, probe.args, {
        cwd: projectRoot, encoding: 'utf8', stdio: 'pipe', timeout: 3000,
        shell: process.platform === 'win32',
      });
      if (detected.status === 0) {
        available = true;
        detail = `${command}: ${(detected.stdout || detected.stderr || '').trim()}`;
        break;
      }
    }
    const result = { name: probe.name, status: available ? 'ok' : 'missing', detail };
    toolchains.push(result);
    checks.push(result);
  }

  const projectTypes = [];
  for (const [file, label] of [
    ['package.json', 'Node.js'], ['pyproject.toml', 'Python'], ['go.mod', 'Go'],
    ['Cargo.toml', 'Rust'], ['pom.xml', 'Java/Maven'],
    ['build.gradle', 'Java/Gradle'], ['build.gradle.kts', 'Java/Gradle'],
    ['Gemfile', 'Ruby'], ['tsconfig.json', 'TypeScript'],
    ['composer.json', 'PHP'], ['Package.swift', 'Swift'],
    ['CMakeLists.txt', 'C/C++'], ['Makefile', 'Native build'],
    ['build.zig', 'Zig'],
  ]) {
    if (existsSync(path.join(projectRoot, file))) projectTypes.push(label);
  }
  checks.push({ name: 'Project', status: projectTypes.length ? 'ok' : 'unknown', detail: projectTypes.length ? projectTypes.join(', ') : 'No supported project manifest detected' });

  const configFile = path.join(projectRoot, '.forge', 'config.json');
  if (existsSync(configFile)) {
    try {
      const config = readJson(configFile, '.forge/config.json');
      checks.push({
        name: 'FORGE configuration',
        status: [1, 2].includes(config.version) ? (config.version === 1 ? 'legacy' : 'ok') : 'invalid',
        detail: config.version === 1 ? 'Version 1 configuration loaded; run forge config migrate' : config.version === 2 ? 'Version 2 configuration loaded' : 'Unsupported configuration version',
      });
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
    toolchains,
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

function runConfig(projectRoot, positionals, flags, io) {
  const action = positionals.shift();
  const file = path.join(projectRoot, '.forge', 'config.json');
  if (!existsSync(file)) throw new Error('FORGE is not initialised here; run forge init first');
  const config = readJson(file, '.forge/config.json');
  if (action === 'show') {
    const display = config.version === 2
      ? { ...config, verification: {
        ...config.verification,
        resourceBudget: getProjectResourceBudget(projectRoot),
        environmentAllowlist: getProjectEnvironmentAllowlist(projectRoot),
      } }
      : config;
    writeJson(io, display);
    return 0;
  }
  if (action === 'set') {
    const key = positionals.shift();
    const value = positionals.shift();
    if (positionals.length || typeof key !== 'string' || typeof value !== 'string') {
      throw new Error('usage: forge config set <verification.profile|verification.environmentAllowlist|verification.resourceBudget.*|retention.maxEvents> <value>');
    }
    if (config.version !== 2) throw new Error('configuration must be schema version 2; run forge config migrate first');
    if (!config.verification || typeof config.verification !== 'object' || !config.retention || typeof config.retention !== 'object') {
      throw new Error('configuration schema is invalid; run forge config migrate to repair legacy defaults');
    }
    let normalized;
    if (key === 'verification.profile') {
      if (!['quick', 'standard', 'release'].includes(value)) {
        throw new Error('verification.profile must be quick, standard or release');
      }
      config.verification.profile = value;
      normalized = value;
    } else if (key === 'verification.environmentAllowlist') {
      const names = value.toLowerCase() === 'none' ? [] : value.split(',').map((name) => name.trim());
      config.verification.environmentAllowlist = normalizeEnvironmentAllowlist(names);
      normalized = config.verification.environmentAllowlist;
    } else if (key.startsWith('verification.resourceBudget.')) {
      const budgetKey = key.slice('verification.resourceBudget.'.length);
      const bounds = {
        maxConcurrency: [1, 8],
        maxCheckTimeoutSeconds: [1, 1800],
        maxOutputBytes: [1024, 16 * 1024 * 1024],
        maxChecksPerRun: [1, 500],
      }[budgetKey];
      const count = Number(value);
      if (!bounds || !/^[0-9]+$/.test(value) || !Number.isSafeInteger(count)
        || count < bounds[0] || count > bounds[1]) {
        throw new Error('resource budget value is invalid or outside its supported range');
      }
      config.verification.resourceBudget = {
        ...getProjectResourceBudget(projectRoot),
        [budgetKey]: count,
      };
      normalized = count;
    } else if (key === 'retention.maxEvents') {
      const count = Number(value);
      if (!Number.isSafeInteger(count) || count < 100 || count > 50000) {
        throw new Error('retention.maxEvents must be an integer between 100 and 50000');
      }
      config.retention.maxEvents = count;
      normalized = count;
    } else {
      throw new Error('unsupported configuration key; supported keys: verification.profile, verification.resourceBudget.maxConcurrency, verification.resourceBudget.maxCheckTimeoutSeconds, verification.resourceBudget.maxOutputBytes, verification.resourceBudget.maxChecksPerRun, verification.environmentAllowlist, retention.maxEvents');
    }
    writeJsonAtomic(file, config);
    const result = { command: 'config set', key, value: normalized, status: 'updated' };
    if (flags.json) writeJson(io, result);
    else io.stdout.write(`Updated ${key} = ${normalized}\n`);
    return 0;
  }
  if (action !== 'migrate') throw new Error('usage: forge config <show|set|migrate>');
  if (config.version === 2) {
    const result = { command: 'config migrate', status: 'current', version: 2 };
    if (flags.json) writeJson(io, result);
    else io.stdout.write('FORGE configuration is already at version 2.\n');
    return 0;
  }
  if (config.version !== 1) throw new Error('unsupported FORGE configuration version; refusing to rewrite it');
  const migrated = {
    ...config,
    version: 2,
    verification: config.verification && typeof config.verification === 'object'
      ? config.verification
      : { profile: 'standard' },
    retention: config.retention && typeof config.retention === 'object'
      ? config.retention
      : { maxEvents: 5000 },
  };
  writeJsonAtomic(file, migrated);
  const result = { command: 'config migrate', status: 'migrated', fromVersion: 1, version: 2 };
  if (flags.json) writeJson(io, result);
  else io.stdout.write('Migrated FORGE configuration from version 1 to version 2.\n');
  return 0;
}

function writeNewFile(file, content) {
  const descriptor = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
  try { writeFileSync(descriptor, content); } finally { closeSync(descriptor); }
}

function runInit(projectRoot, flags, io) {
  const forgeDirectory = path.join(projectRoot, '.forge');
  const configFile = path.join(forgeDirectory, 'config.json');
  const policyFile = path.join(forgeDirectory, 'policy.json');
  const eventFile = path.join(projectRoot, EVENT_FILE);
  mkdirSync(forgeDirectory, { recursive: true, mode: 0o700 });
  const config = {
    version: 2,
    project: path.basename(projectRoot),
    createdAt: new Date().toISOString(),
    evidenceFile: EVENT_FILE,
    verification: { profile: 'standard' },
    retention: { maxEvents: 5000 },
  };
  if (flags.force) {
    writeJsonAtomic(configFile, config);
    writeJsonAtomic(policyFile, createDefaultPolicy());
  } else {
    const lockFile = path.join(forgeDirectory, '.init.lock');
    let lock;
    let createdConfig = false;
    try {
      lock = openSync(lockFile, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
      writeNewFile(configFile, `${JSON.stringify(config, null, 2)}\n`);
      createdConfig = true;
      writeNewFile(policyFile, `${JSON.stringify(createDefaultPolicy(), null, 2)}\n`);
    } catch (cause) {
      if (createdConfig) {
        try { unlinkSync(configFile); } catch { /* Do not mask the original initialisation failure. */ }
      }
      if (cause && cause.code === 'EEXIST') throw new Error('FORGE is already initialised here; use --force to replace its configuration and policy');
      throw cause;
    } finally {
      if (lock !== undefined) {
        closeSync(lock);
        try { unlinkSync(lockFile); } catch { /* Lock cleanup must not hide the primary result. */ }
      }
    }
  }
  try { writeNewFile(eventFile, ''); } catch (cause) {
    if (!cause || cause.code !== 'EEXIST') throw cause;
  }
  io.stdout.write(`Initialised FORGE in ${forgeDirectory}\n`);
  io.stdout.write('Tool access defaults to deny. Explicitly allow only the tools your workflow needs.\n');
  return 0;
}

function runBackends(projectRoot, flags, io) {
  const profile = flags.profile || 'standard';
  const detected = createVerificationPlan(projectRoot, { profile });
  const manifest = applyVerificationManifest(projectRoot, detected.steps);
  const plan = { ...detected, steps: manifest.steps, manifest };
  const labels = {
    node: 'Node.js',
    typescript: 'TypeScript',
    python: 'Python',
    go: 'Go',
    rust: 'Rust',
    java: 'Java',
    css: 'CSS',
    html: 'HTML',
    shell: 'Shell',
  };
  const groups = new Map();
  for (const step of plan.steps) {
    if (!groups.has(step.adapter)) {
      groups.set(step.adapter, {
        id: step.adapter,
        name: labels[step.adapter] || step.adapter,
        checks: [],
      });
    }
    groups.get(step.adapter).checks.push({
      name: step.name,
      command: step.command,
      args: step.args,
      shell: step.shell,
      timeoutMs: step.timeoutMs,
      ...(step.dependsOn?.length ? { dependsOn: [...step.dependsOn] } : {}),
      ...(step.runWhen ? { runWhen: { ...step.runWhen } } : {}),
    });
  }
  const backends = [...groups.values()];
  const result = {
    command: 'backends',
    project: projectRoot,
    profile,
    backendCount: backends.length,
    checkCount: plan.steps.length,
    manifest: { applied: manifest.applied, path: manifest.path, checkCount: plan.steps.length },
    backends,
  };
  if (flags.json) {
    writeJson(io, result);
    return 0;
  }
  io.stdout.write('FORGE verification backends · ' + projectRoot + '\n');
  io.stdout.write('Profile: ' + profile + ' · ' + result.backendCount + ' backend(s) · ' + result.checkCount + ' check(s)\n\n');
  for (const backend of backends) {
    io.stdout.write(backend.name + ' · ' + backend.checks.length + ' check(s)\n');
    for (const check of backend.checks) {
      io.stdout.write('  ' + check.name + '  ' + [check.command, ...check.args].join(' ') + '\n');
    }
    io.stdout.write('\n');
  }
  io.stdout.write('Checks are planned from detected manifests. Run them with forge verify . --profile ' + profile + '.\n');
  return 0;
}

async function runVerify(projectRoot, flags, io, env = process.env, signal) {
  let timeoutMs;
  let retries = 0;
  let concurrency = 1;
  if (flags.retries !== undefined) {
    if (typeof flags.retries !== 'string' || !/^[0-9]+$/.test(flags.retries)) {
      throw new Error('--retries must be an integer between 0 and 3');
    }
    retries = Number(flags.retries);
    if (!Number.isSafeInteger(retries) || retries < 0 || retries > 3) {
      throw new Error('--retries must be an integer between 0 and 3');
    }
  }
  if (flags.concurrency !== undefined) {
    if (typeof flags.concurrency !== 'string' || !/^[0-9]+$/.test(flags.concurrency)) {
      throw new Error('--concurrency must be an integer between 1 and 8');
    }
    concurrency = Number(flags.concurrency);
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      throw new Error('--concurrency must be an integer between 1 and 8');
    }
  }
  if (flags.timeout !== undefined) {
    if (typeof flags.timeout !== 'string' || !/^[0-9]+$/.test(flags.timeout)) {
      throw new Error('--timeout must be an integer between 1 and 1800 seconds');
    }
    const seconds = Number(flags.timeout);
    if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 1800) {
      throw new Error('--timeout must be an integer between 1 and 1800 seconds');
    }
    timeoutMs = seconds * 1000;
  }
  if (flags['stream-json'] !== undefined && flags['stream-json'] !== true) throw new Error('--stream-json does not accept a value');
  if (flags['stream-json'] && flags.json) throw new Error('--stream-json cannot be combined with --json');
  if (flags['stream-json'] && flags['dry-run']) throw new Error('--stream-json cannot be combined with --dry-run');
  if (flags.junit !== undefined && (typeof flags.junit !== 'string' || !flags.junit.trim())) {
    throw new Error('--junit requires a report file path');
  }
  if (flags.junit !== undefined && flags['dry-run']) throw new Error('--junit cannot be combined with --dry-run');
  const configFile = path.join(projectRoot, '.forge', 'config.json');
  const config = existsSync(configFile) ? readJson(configFile, '.forge/config.json') : {};
  const configuredProfile = config.version === 2 && config.verification && typeof config.verification.profile === 'string'
    ? config.verification.profile : 'standard';
  const resourceBudget = getProjectResourceBudget(projectRoot);
  if (concurrency > resourceBudget.maxConcurrency) {
    throw new Error('--concurrency exceeds this project\'s budget of ' + resourceBudget.maxConcurrency + ' workers.');
  }
  if (timeoutMs !== undefined && timeoutMs > resourceBudget.maxCheckTimeoutSeconds * 1000) {
    throw new Error('--timeout exceeds this project\'s budget of ' + resourceBudget.maxCheckTimeoutSeconds + ' seconds.');
  }
  const effectiveTimeoutMs = timeoutMs || Math.min(120, resourceBudget.maxCheckTimeoutSeconds) * 1000;
  const detectedPlan = createVerificationPlan(projectRoot, { profile: flags.profile || configuredProfile });
  const manifest = applyVerificationManifest(projectRoot, detectedPlan.steps);
  const plan = { ...detectedPlan, steps: manifest.steps, manifest };
  const hooks = discoverVerificationHooks(projectRoot, { timeoutSeconds: Math.ceil(effectiveTimeoutMs / 1000) });
  if (flags.approve !== undefined && flags.approve !== true) throw new Error('--approve does not accept a value.');
  const approval = flags.approve
    ? createApprovalReceipt({ actor: os.userInfo().username, method: 'cli-flag', scope: 'verification-run' })
    : null;
  let selectedSteps = plan.steps;
  let selectedNames = null;
  let selectionMode = null;
  if (flags['failed-only'] !== undefined && flags['failed-only'] !== true) {
    throw new Error('--failed-only does not accept a value');
  }
  if (flags['failed-only'] && flags.only !== undefined) {
    throw new Error('--failed-only cannot be combined with --only');
  }
  if (flags['failed-only']) {
    const latestVerification = readEvidence(projectRoot).slice().reverse()
      .find((event) => event.type === 'verification');
    if (!latestVerification || latestVerification.status !== 'failed') {
      throw new Error('--failed-only requires the latest verification to have failed');
    }
    selectedNames = [...new Set((Array.isArray(latestVerification.checks) ? latestVerification.checks : [])
      .filter((check) => check.status === 'failed' || check.status === 'error')
      .map((check) => check.name).filter((name) => typeof name === 'string'))];
    if (!selectedNames.length) {
      throw new Error('--failed-only could not find failed checks in the latest verification evidence');
    }
    selectionMode = 'failed-only';
  } else if (flags.only !== undefined) {
    if (typeof flags.only !== 'string' || !flags.only.trim()) {
      throw new Error('--only requires one or more comma-separated check names');
    }
    selectedNames = [...new Set(flags.only.split(',').map((name) => name.trim()))];
    if (selectedNames.some((name) => !name)) {
      throw new Error('--only contains an empty check name');
    }
    selectionMode = 'manual';
  }
  const retryBudgets = new Map();
  if (flags['retry-budget'] !== undefined) {
    if (typeof flags['retry-budget'] !== 'string' || !flags['retry-budget'].trim()) {
      throw new Error('--retry-budget requires CHECK=N entries');
    }
    for (const entry of flags['retry-budget'].split(',')) {
      const match = entry.trim().match(/^([^=]+)=([0-3])$/);
      if (!match) throw new Error('--retry-budget entries must use CHECK=0..3 syntax');
      const name = match[1].trim();
      if (!name) throw new Error('--retry-budget contains an empty check name');
      if (retryBudgets.has(name)) throw new Error('--retry-budget contains duplicate check: ' + name);
      retryBudgets.set(name, Number(match[2]));
    }
  }
  if (selectedNames) {
    const available = new Set(plan.steps.map((step) => step.name));
    const unknown = selectedNames.filter((name) => !available.has(name));
    if (unknown.length) {
      throw new Error('Selected check(s) are no longer in this project plan: ' + unknown.join(', ') + '. Available: ' + [...available].join(', '));
    }
    selectedSteps = selectVerificationSteps(plan.steps, selectedNames);
  }
  const knownSteps = new Set(plan.steps.map((step) => step.name));
  const unknownRetryBudgets = [...retryBudgets.keys()].filter((name) => !knownSteps.has(name));
  if (unknownRetryBudgets.length) {
    throw new Error('--retry-budget references unknown check(s): ' + unknownRetryBudgets.join(', ') + '. Available: ' + [...knownSteps].join(', '));
  }
  if (selectedSteps.length + hooks.total > resourceBudget.maxChecksPerRun) {
    throw new Error('selected checks exceed this project\'s budget of ' + resourceBudget.maxChecksPerRun + ' total steps.');
  }
  selectedSteps = selectedSteps.map((step) => ({
    ...step,
    timeoutMs: Math.min(step.timeoutMs || effectiveTimeoutMs, resourceBudget.maxCheckTimeoutSeconds * 1000),
    retryBudget: retryBudgets.has(step.name) ? retryBudgets.get(step.name) : retries,
  }));
  if (flags['dry-run']) {
    const result = {
      command: 'verify', project: projectRoot, profile: plan.profile, dryRun: true, concurrency,
      approvalRequired: hooks.requireApproval === true,
      manifest: { applied: manifest.applied, path: manifest.path, checkCount: plan.steps.length },
      prerequisiteChecks: selectedNames
        ? selectedSteps.filter((step) => !selectedNames.includes(step.name)).map((step) => step.name)
        : [],
      hooks: {
        preVerification: hooks.preVerification.map(({ name, scriptName, command, args }) => ({ name, scriptName, command, args })),
        postVerification: hooks.postVerification.map(({ name, scriptName, command, args }) => ({ name, scriptName, command, args })),
      },
      checks: selectedSteps.map((step) => ({
        adapter: step.adapter,
        name: step.name,
        command: step.command,
        args: step.args,
        timeoutMs: Math.min(effectiveTimeoutMs, resourceBudget.maxCheckTimeoutSeconds * 1000) || step.timeoutMs || 120_000,
        retryBudget: step.retryBudget,
        enabled: step.enabled !== false,
        ...(step.skipReason ? { skipReason: step.skipReason } : {}),
        ...(step.condition ? { condition: step.condition } : {}),
        ...(step.runWhen ? { runWhen: { ...step.runWhen } } : {}),
        ...(step.dependsOn?.length ? { dependsOn: [...step.dependsOn] } : {}),
      })),
      selectedChecks: selectedNames,
      selectionMode,
    };
    if (flags.json) writeJson(io, result);
    else {
      io.stdout.write('FORGE verification plan · ' + plan.profile + ' · ' + concurrency + ' worker(s)\n');
      for (const hook of [...result.hooks.preVerification, ...result.hooks.postVerification]) io.stdout.write('  HOOK  ' + hook.name + ' · ' + hook.command + ' ' + hook.args.join(' ') + '\n');
      for (const step of result.checks) io.stdout.write('  ' + step.name.padEnd(18) + ' ' + step.command + ' ' + step.args.join(' ') + ' · ' + Math.ceil(step.timeoutMs / 1000) + 's timeout\n');
      if (result.manifest.applied) io.stdout.write('Workspace manifest applied: ' + result.manifest.path + '\n');
      if (result.prerequisiteChecks.length) {
        io.stdout.write('Automatically included prerequisites: ' + result.prerequisiteChecks.join(', ') + '\n');
      }
      io.stdout.write('Dry run only: no project commands were started.\n');
    }
    return 0;
  }
  if (hooks.requireApproval && !approval) {
    throw new Error('This workspace requires manual approval. Review `forge verify --dry-run`, then rerun with --approve.');
  }
  const correlationId = randomUUID();
  const started = Date.now();
  const onEvent = flags['stream-json'] ? (event) => io.stdout.write(JSON.stringify(event) + String.fromCharCode(10)) : undefined;
  const checks = await runVerificationLifecycleAsync(selectedSteps, projectRoot, {
    hooks,
    maxChecksPerRun: resourceBudget.maxChecksPerRun,
    timeoutSeconds: Math.ceil(effectiveTimeoutMs / 1000),
    approval,
    capture: Boolean(flags.json || flags.junit || flags['stream-json']), env, timeoutMs: effectiveTimeoutMs, retries,
    concurrency, maxOutputBytes: resourceBudget.maxOutputBytes, onEvent, correlationId, signal, failFast: Boolean(flags['fail-fast']),
  });
  const cancelled = Boolean(signal?.aborted) || checks.some((check) => check.status === 'cancelled');
  const passed = checks.length > 0 && checks.every((check) => check.status === 'passed');
  const result = {
    command: 'verify', project: projectRoot, profile: plan.profile, correlationId,
    status: cancelled ? 'cancelled' : passed ? 'passed' : 'failed', durationMs: Date.now() - started,
    manifest: { applied: manifest.applied, path: manifest.path, checkCount: plan.steps.length },
    selectedChecks: selectedNames,
    prerequisiteChecks: selectedNames
      ? selectedSteps.filter((step) => !selectedNames.includes(step.name)).map((step) => step.name)
      : [],
    selectionMode,
    ...(approval ? { approval } : {}),
    checks: checks.map(({ output, ...check }) => check),
  };
  recordEvent(projectRoot, {
    type: 'verification', status: result.status, profile: plan.profile, correlationId, selectionMode,
    ...(approval ? { approval } : {}),
    checks: checks.map(({ name, status, exitCode, attempts, retryCount }) => ({ name, status, exitCode, attempts, retryCount })),
  });
  if (flags.junit) {
    const reportFile = path.resolve(projectRoot, flags.junit);
    writeTextAtomic(reportFile, renderJUnitReport(checks, plan.profile, started));
    result.junitReport = path.relative(projectRoot, reportFile) || path.basename(reportFile);
  }
  if (flags['stream-json']) {
    io.stdout.write(JSON.stringify({
      type: 'verification.completed', correlationId, status: result.status,
      durationMs: result.durationMs, profile: result.profile, checks: result.checks,
      manifest: result.manifest,
      prerequisiteChecks: result.prerequisiteChecks,
      junitReport: result.junitReport || null,
      ...(approval ? { approval } : {}),
    }) + String.fromCharCode(10));
  } else if (flags.json) writeJson(io, result);
  else {
    io.stdout.write('\n' + (passed ? '✓' : '✗') + ' Verification ' + result.status + ' · '
      + checks.filter((check) => check.status === 'passed').length + '/' + checks.length
      + ' checks passed (' + plan.profile + ')\n');
    if (result.junitReport) io.stdout.write('JUnit report written to ' + result.junitReport + '\n');
  }
  if (cancelled) {
    const requestedCode = signal?.reason && Number.isInteger(signal.reason.exitCode) ? signal.reason.exitCode : 130;
    return requestedCode;
  }
  return passed ? 0 : 1;
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function listTraces(projectRoot, flags, io) {
  const limitValue = Number(flags.limit ?? 20);
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 500) {
    throw new Error('--limit must be an integer between 1 and 500');
  }
  const format = flags.format || (flags.json ? 'json' : 'table');
  if (!['table', 'json', 'csv'].includes(format)) {
    throw new Error('--format must be table, json or csv');
  }
  let since = null;
  if (flags.since !== undefined) {
    since = Date.parse(flags.since);
    if (!Number.isFinite(since)) throw new Error('--since must be a valid ISO date/time');
  }
  const events = readEvidence(projectRoot);
  const filtered = events.filter((event) => {
    if (flags.type && event.type !== flags.type) return false;
    if (flags.status && event.status !== flags.status) return false;
    if (flags['correlation-id'] && event.correlationId !== flags['correlation-id']) return false;
    if (since !== null) {
      const timestamp = Date.parse(event.timestamp || '');
      if (!Number.isFinite(timestamp) || timestamp < since) return false;
    }
    return true;
  });
  const selected = filtered.slice(-limitValue).reverse();
  if (format === 'json') {
    writeJson(io, {
      command: 'trace list',
      project: projectRoot,
      count: selected.length,
      totalMatches: filtered.length,
      filters: {
        type: flags.type || null,
        status: flags.status || null,
        since: flags.since || null,
        correlationId: flags['correlation-id'] || null,
      },
      events: selected,
    });
  } else if (format === 'csv') {
    const columns = ['timestamp', 'id', 'correlationId', 'type', 'status', 'tool', 'action', 'reason'];
    io.stdout.write(columns.join(',') + '\n');
    for (const event of selected) io.stdout.write(columns.map((column) => csvCell(event[column])).join(',') + '\n');
  } else if (!selected.length) {
    io.stdout.write('No execution evidence matches these filters.\n');
  } else {
    io.stdout.write(`Recent FORGE events · ${selected.length} of ${filtered.length} matches\n`);
    for (const event of selected) {
      io.stdout.write(`${event.timestamp}  ${String(event.status || 'info').padEnd(8)} ${event.type}  ${event.id}  [${event.correlationId || 'unlinked'}]\n`);
    }
  }
  return 0;
}

function mutatePolicy(projectRoot, action, name, io) {
  if (!name || !isToolPattern(name)) throw new Error('provide a valid tool name or policy pattern');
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
    writeJson(io, readPolicy(projectRoot));
    return 0;
  }
  if (subcommand === 'allow' || subcommand === 'deny') {
    return mutatePolicy(projectRoot, subcommand, positionals.shift() || flags.tool, io);
  }
  if (subcommand === 'check' || subcommand === 'explain') {
    const name = flags.tool || positionals.shift();
    if (!name || !isToolName(name)) throw new Error(`usage: forge guard ${subcommand} --tool <name>`);
    const result = { command: `guard ${subcommand}`, tool: name, ...evaluateToolPolicy(readPolicy(projectRoot), name) };
    if (subcommand === 'check') {
      recordEvent(projectRoot, { type: 'guard-decision', status: result.decision, tool: name, reason: result.reason, matchedRule: result.matchedRule });
    }
    if (flags.json || subcommand === 'explain') writeJson(io, result);
    else io.stdout.write(`${result.decision.toUpperCase()} ${name} (${result.reason}${result.matchedRule ? `: ${result.matchedRule}` : ''})\n`);
    return subcommand === 'explain' || result.decision === 'allow' ? 0 : 1;
  }
  throw new Error('usage: forge guard <check|explain|allow|deny|policy show>');
}

function verifyHook(positionals, flags, projectRoot, io, env = process.env) {
  const fileArgument = positionals.shift();
  const secretName = flags['secret-env'];
  const signature = flags.signature;
  if (!fileArgument || typeof secretName !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(secretName) || typeof signature !== 'string') {
    throw new Error('usage: forge hooks verify FILE --secret-env ENV_NAME --signature sha256=<hex> [--timestamp UNIX_SECONDS]');
  }
  const secret = env[secretName];
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 16) throw new Error(`environment variable ${secretName} must contain a webhook secret of at least 16 bytes`);
  const timestampValue = flags.timestamp;
  const timestamped = timestampValue !== undefined;
  let timestampMs = null;
  let toleranceSeconds = 300;
  if (timestamped) {
    if (typeof timestampValue !== 'string' || !/^\d{1,12}$/.test(timestampValue) || !Number.isSafeInteger(Number(timestampValue))) {
      throw new Error('--timestamp must be a Unix timestamp in whole seconds');
    }
    timestampMs = Number(timestampValue) * 1000;
    if (!Number.isSafeInteger(timestampMs) || timestampMs <= 0) throw new Error('--timestamp is outside the supported range');
    if (flags['tolerance-seconds'] !== undefined) toleranceSeconds = Number(flags['tolerance-seconds']);
    if (!Number.isSafeInteger(toleranceSeconds) || toleranceSeconds < 1 || toleranceSeconds > 86400) {
      throw new Error('--tolerance-seconds must be an integer between 1 and 86400');
    }
  } else if (flags['tolerance-seconds'] !== undefined) {
    throw new Error('--tolerance-seconds requires --timestamp');
  }
  const file = path.resolve(projectRoot, fileArgument);
  const suppliedHex = signature.startsWith('sha256=') ? signature.slice(7) : signature;
  if (!/^[a-fA-F0-9]{64}$/.test(suppliedHex)) throw new Error('signature must be a SHA-256 HMAC hex digest');
  let descriptor;
  let payload;
  try {
    const safeFlags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0);
    descriptor = openSync(file, safeFlags);
    const info = fstatSync(descriptor);
    if (!info.isFile()) throw new Error('payload path must refer to a regular file');
    if (info.size > MAX_HOOK_BYTES) throw new Error(`payload exceeds the ${MAX_HOOK_BYTES} byte safety limit`);
    payload = readFileSync(descriptor);
  } catch (cause) {
    if (cause && ['ENOENT', 'ELOOP', 'ENOTDIR'].includes(cause.code)) throw new Error(`payload file is missing or is a symbolic link: ${file}`);
    throw cause;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
  let valid = true;
  let reason = 'signature-valid';
  if (timestamped && Math.abs(Date.now() - timestampMs) > toleranceSeconds * 1000) {
    valid = false;
    reason = 'timestamp-outside-window';
  }
  const hmac = createHmac('sha256', secret);
  if (timestamped) hmac.update(`${timestampValue}.`);
  const expected = hmac.update(payload).digest();
  const supplied = Buffer.from(suppliedHex, 'hex');
  const signatureValid = supplied.length === expected.length && timingSafeEqual(supplied, expected);
  valid = valid && signatureValid;
  if (!signatureValid) reason = 'signature-mismatch';
  if (valid && timestamped) {
    const reservation = reserveWebhookDelivery(
      projectRoot,
      `${timestampValue}:${suppliedHex.toLowerCase()}`,
      timestampMs + toleranceSeconds * 1000,
    );
    if (!reservation.accepted) {
      valid = false;
      reason = 'replay';
    } else {
      reason = 'first-delivery';
    }
  }
  recordEvent(projectRoot, {
    type: 'webhook-signature',
    status: valid ? 'valid' : reason === 'replay' ? 'replay' : 'invalid',
    payloadBytes: payload.length,
    ...(timestamped ? { webhookTimestamp: new Date(timestampMs).toISOString(), replayProtected: true } : { replayProtected: false }),
    reason,
  });
  const result = {
    command: 'hooks verify',
    valid,
    algorithm: timestamped ? 'hmac-sha256-timestamped' : 'hmac-sha256',
    payloadBytes: payload.length,
    replayProtected: timestamped,
    reason,
    ...(timestamped ? { timestamp: new Date(timestampMs).toISOString(), toleranceSeconds } : {}),
  };
  if (flags.json) writeJson(io, result);
  else io.stdout.write(`${valid ? 'VALID' : 'INVALID'} webhook signature (${result.algorithm}; ${reason})\n`);
  return valid ? 0 : 1;
}

async function promptHidden(label, io, stdin = process.stdin) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    throw new Error('Credential commands require an interactive terminal; passwords and secrets are never accepted as command-line arguments.');
  }
  return new Promise((resolve, reject) => {
    let value = '';
    let finished = false;
    const previousRaw = Boolean(stdin.isRaw);
    const finish = (error) => {
      if (finished) return;
      finished = true;
      stdin.removeListener('data', onData);
      try { stdin.setRawMode(previousRaw); } catch { /* Keep the original prompt result. */ }
      stdin.pause();
      io.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk) => {
      for (const character of String(chunk)) {
        const code = character.charCodeAt(0);
        if (character === '\r' || character === '\n') {
          finish();
          return;
        }
        if (code === 3) {
          finish(new Error('Credential prompt cancelled.'));
          return;
        }
        if (code === 8 || code === 127) {
          if (value.length) {
            value = value.slice(0, -1);
            io.stdout.write('\b \b');
          }
          continue;
        }
        if (code >= 32 && code !== 127) {
          value += character;
          io.stdout.write('*');
        }
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onData);
    io.stdout.write(label);
  });
}

async function runCredentials(positionals, flags, projectRoot, io, overrides) {
  const action = positionals.shift();
  if (!['list', 'add', 'reveal', 'delete'].includes(action)) {
    throw new Error('usage: forge credentials <list|add|reveal|delete>');
  }
  if (action === 'add' && positionals.length !== 1) {
    throw new Error('usage: forge credentials add LABEL [--username USER] [--notes TEXT] [--id ID]');
  }
  if ((action === 'reveal' || action === 'delete') && (positionals.length !== 1 || !positionals[0])) {
    throw new Error('usage: forge credentials ' + action + ' ID');
  }
  if (action === 'list' && positionals.length) throw new Error('usage: forge credentials list [--json]');
  for (const key of Object.keys(flags)) {
    if (!['json', 'username', 'notes', 'id'].includes(key)) throw new Error('Unsupported credential option: --' + key);
  }
  const prompt = overrides.promptSecret || ((label) => promptHidden(label, io, overrides.stdin || process.stdin));
  const password = await prompt('FORGE owner password: ');
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
    throw new Error('The owner password must contain 12–256 characters.');
  }
  const auth = overrides.vaultAuth || createGuiAuth({ workspacePath: projectRoot });
  const vault = auth.openCredentialVault(password);
  if (action === 'list') {
    const entries = vault.list();
    if (flags.json) writeJson(io, { credentials: entries, encryptedAtRest: true });
    else {
      io.stdout.write('FORGE encrypted credential vault · ' + entries.length + ' entr(y/ies)\n');
      for (const entry of entries) {
        io.stdout.write('  ' + entry.id + '  ' + entry.label
          + (entry.username ? ' · ' + entry.username : '')
          + ' · ' + entry.secretLength + ' character secret\n');
      }
    }
    return 0;
  }
  if (action === 'add') {
    const label = positionals[0];
    const secret = await prompt('Credential secret (hidden): ');
    if (!secret) throw new Error('Credential secret cannot be empty.');
    const entry = vault.save({
      id: flags.id,
      label,
      username: flags.username || '',
      notes: flags.notes || '',
      secret,
    });
    if (flags.json) writeJson(io, { credential: entry, encryptedAtRest: true });
    else io.stdout.write('Encrypted credential saved · ' + entry.id + ' · ' + entry.label + '\n');
    return 0;
  }
  if (action === 'reveal') {
    const entry = vault.reveal(positionals[0]);
    if (flags.json) writeJson(io, { credential: entry });
    else {
      io.stdout.write('Credential: ' + entry.label + '\n');
      if (entry.username) io.stdout.write('Username: ' + entry.username + '\n');
      io.stdout.write('Secret: ' + entry.secret + '\n');
    }
    return 0;
  }
  const entry = vault.list().find((item) => item.id === positionals[0]);
  if (!entry) throw new Error('Credential was not found in the local vault.');
  const confirmation = await prompt('Type DELETE to permanently remove "' + entry.label + '": ');
  if (confirmation !== 'DELETE') throw new Error('Credential deletion cancelled; no data was changed.');
  const result = vault.delete(positionals[0]);
  if (flags.json) writeJson(io, result);
  else io.stdout.write('Deleted credential · ' + result.id + '\n');
  return 0;
}

function readBoundedText(file, maxBytes = 1024 * 1024) {
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > maxBytes) return null;
    return readFileSync(descriptor, 'utf8');
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function runDeepInspect(projectRoot, add) {
  const workflowDirectory = path.join(projectRoot, '.github', 'workflows');
  let workflowNames = [];
  try {
    workflowNames = readdirSync(workflowDirectory)
      .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
      .sort();
  } catch { /* A missing workflow directory is already reported by the basic inspection. */ }
  const workflows = workflowNames.map((name) => ({
    name,
    content: readBoundedText(path.join(workflowDirectory, name)),
  })).filter((workflow) => workflow.content !== null);
  if (workflows.length) {
    const missingPermissions = workflows.filter((workflow) => !/^\s*permissions\s*:/m.test(workflow.content));
    const broadPermissions = workflows.filter((workflow) => /permissions\s*:\s*write-all/i.test(workflow.content));
    add('Workflow least-privilege permissions',
      !missingPermissions.length && !broadPermissions.length ? 'pass' : 'warn',
      missingPermissions.length || broadPermissions.length
        ? `${missingPermissions.length} workflow(s) lack an explicit permissions block; ${broadPermissions.length} use write-all`
        : 'Every workflow declares explicit permissions without write-all',
      '.github/workflows');
    const actionRefs = workflows.flatMap((workflow) => {
      const refs = [];
      const matcher = /^\s*uses:\s*([^\s]+)@([^\s#]+)/gm;
      let match;
      while ((match = matcher.exec(workflow.content)) !== null) {
        if (!match[1].startsWith('./')) refs.push({ action: match[1], version: match[2], workflow: workflow.name });
      }
      return refs;
    });
    const mutableRefs = actionRefs.filter((reference) => !/^[a-f0-9]{40}$/i.test(reference.version));
    add('Immutable GitHub Action references',
      actionRefs.length && !mutableRefs.length ? 'pass' : 'warn',
      actionRefs.length
        ? `${actionRefs.length - mutableRefs.length}/${actionRefs.length} action reference(s) use a full commit SHA; version tags are mutable`
        : 'No external action references found',
      '.github/workflows');
    const ci = workflows.find((workflow) => workflow.name === 'ci.yml' || workflow.name === 'ci.yaml');
    add('Browser end-to-end coverage',
      ci && /playwright/i.test(ci.content) ? 'pass' : 'warn',
      ci && /playwright/i.test(ci.content) ? 'CI runs a Playwright browser suite' : 'No Playwright browser suite found in the CI workflow',
      '.github/workflows');
    add('Python adapter integration',
      existsSync(path.join(projectRoot, 'e2e', 'python_adapter_test.py')) ? 'pass' : 'warn',
      existsSync(path.join(projectRoot, 'e2e', 'python_adapter_test.py')) ? 'Python adapter integration is present' : 'No Python adapter integration test found',
      'e2e/python_adapter_test.py');
  } else {
    add('Deep workflow analysis', 'warn', 'No readable GitHub Actions workflow files found', '.github/workflows');
  }

  const dockerfile = readBoundedText(path.join(projectRoot, 'Dockerfile'));
  if (dockerfile !== null) {
    const userMatch = /^\s*USER\s+([^\s]+)/mi.exec(dockerfile);
    const runtimeUser = userMatch ? userMatch[1].split(':')[0].toLowerCase() : '';
    const nonRoot = Boolean(runtimeUser) && runtimeUser !== 'root' && runtimeUser !== '0';
    add('Container non-root execution', nonRoot ? 'pass' : 'warn',
      nonRoot ? 'Dockerfile declares a non-root runtime user' : 'Dockerfile does not declare a non-root runtime user',
      'Dockerfile');
    const ignore = readBoundedText(path.join(projectRoot, '.dockerignore')) || '';
    const excludesSecrets = /^\.env(?:\.|$)/m.test(ignore);
    const excludesGit = /^\.git$/m.test(ignore);
    add('Container build context hygiene',
      excludesSecrets && excludesGit ? 'pass' : 'warn',
      excludesSecrets && excludesGit ? '.dockerignore excludes environment files and Git metadata' : 'Add .env and .git exclusions to .dockerignore',
      '.dockerignore');
  } else {
    add('Container runtime posture', 'warn', 'No Dockerfile found; container checks were not applicable', 'Dockerfile');
  }

  const dependabot = readBoundedText(path.join(projectRoot, '.github', 'dependabot.yml'))
    || readBoundedText(path.join(projectRoot, '.github', 'dependabot.yaml'));
  add('Automated dependency updates', dependabot ? 'pass' : 'warn',
    dependabot ? 'Dependabot configuration is present' : 'No Dependabot configuration found',
    '.github/dependabot.yml');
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

  if (flags.deep) runDeepInspect(projectRoot, add);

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



function runContainerManifest(positionals, flags, projectRoot, io, manifestRunner) {
  if (positionals.shift() !== 'manifest' || positionals.shift() !== 'verify') {
    throw new Error('usage: forge container manifest verify IMAGE@SHA256_DIGEST [--platforms OS/ARCH,...]');
  }
  const reference = positionals.shift();
  if (typeof reference !== 'string' || positionals.length
    || (Object.hasOwn(flags, 'platforms') && typeof flags.platforms !== 'string')) {
    throw new Error('usage: forge container manifest verify IMAGE@SHA256_DIGEST [--platforms OS/ARCH,...] [--json]');
  }
  const requiredPlatforms = Object.hasOwn(flags, 'platforms')
    ? flags.platforms.split(',')
    : DEFAULT_REQUIRED_PLATFORMS;
  const result = verifyContainerManifest({
    reference,
    requiredPlatforms,
    ...(manifestRunner === undefined ? {} : { run: manifestRunner }),
  });
  recordEvent(projectRoot, {
    type: 'container-manifest-verification',
    status: result.ok ? 'verified' : 'failed',
    reference,
    requiredPlatforms,
    verifiedPlatforms: result.verifiedPlatforms,
  });
  if (flags.json) writeJson(io, result);
  else io.stdout.write(result.ok
    ? 'VERIFIED ' + reference + ' (' + result.verifiedPlatforms.join(', ') + ')\n'
    : 'INVALID ' + reference + ' (' + result.error + ')\n');
  return result.ok ? 0 : 1;
}

function runContainer(positionals, flags, projectRoot, io, signatureRunner) {
  const action = positionals.shift();
  if (action !== 'verify') throw new Error('usage: forge container verify IMAGE@SHA256_DIGEST --identity GITHUB_WORKFLOW_IDENTITY');
  const reference = positionals.shift();
  if (typeof reference !== 'string' || positionals.length
    || typeof flags.identity !== 'string' || !flags.identity.trim()) {
    throw new Error('usage: forge container verify IMAGE@SHA256_DIGEST --identity GITHUB_WORKFLOW_IDENTITY [--json]');
  }
  const result = verifyContainerSignature({
    reference,
    identity: flags.identity,
    ...(signatureRunner === undefined ? {} : { run: signatureRunner }),
  });
  recordEvent(projectRoot, {
    type: 'container-signature-verification',
    status: result.ok ? 'verified' : 'failed',
    reference,
    signerIdentity: flags.identity,
    verification: 'sigstore-keyless-cosign',
  });
  if (flags.json) writeJson(io, result);
  else io.stdout.write(result.ok
    ? 'VERIFIED ' + reference + ' (' + result.signatureCount + ' Sigstore signature(s); trusted FORGE workflow identity)\n'
    : 'INVALID ' + reference + ' (' + result.error + ')\n');
  return result.ok ? 0 : 1;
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
    const engineAction = command === 'engine' ? positionals[0] : null;
    const profileDirectory = command === 'profiles'
      ? (positionals[0] === 'list' ? (positionals[1] || '.') : (positionals[2] || '.')) : '.';
    const exportDirectory = command === 'export'
      ? (positionals[0] === 'plan' ? (positionals[1] || '.') : (positionals[2] || '.')) : '.';
    if (command === 'update') {
      if (positionals.length) throw new Error('usage: forge update [--check] [--yes] [--json]');
      if (flags.check && flags.yes) throw new Error('--check and --yes cannot be used together.');
      const check = overrides.checkForUpdates || checkForUpdates;
      const status = await check({
        packageRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
        platform: overrides.platform || process.platform,
        spawn: overrides.spawn,
        fetchImplementation: overrides.fetchImplementation || globalThis.fetch,
      });
      if (flags.check || !status.updateAvailable) {
        if (flags.json) writeJson(io, status);
        else {
          io.stdout.write('FORGE ' + status.currentVersion + ' · ' + status.installation.source.toUpperCase()
            + ' · ' + status.installation.channel.toUpperCase() + '\n');
          io.stdout.write(status.message + '\n');
          if (status.target) io.stdout.write('Target: ' + (status.target.version || status.target.ref) + '\n');
        }
        return 0;
      }
      let confirmed = Boolean(flags.yes);
      if (!confirmed && typeof overrides.confirmUpdate === 'function') confirmed = await overrides.confirmUpdate(status);
      else if (!confirmed && (overrides.stdin || process.stdin).isTTY) {
        const { createInterface } = await import('node:readline/promises');
        const prompt = createInterface({ input: overrides.stdin || process.stdin, output: io.stdout });
        try { confirmed = /^y(es)?$/i.test((await prompt.question('Install this FORGE update? [y/N] ')).trim()); }
        finally { prompt.close(); }
      }
      if (!confirmed) {
        if (flags.json) writeJson(io, { ...status, applied: false, message: 'Update cancelled. Re-run with --yes to apply.' });
        else io.stdout.write('Update cancelled. Re-run with: forge update --yes\n');
        return 0;
      }
      const apply = overrides.applyUpdate || applyUpdate;
      const result = await apply({ status, platform: overrides.platform || process.platform, env: overrides.env || process.env, spawn: overrides.spawn });
      if (flags.json) writeJson(io, { ...status, applied: true, result });
      else io.stdout.write(result.message + '\n');
      return 0;
    }
    const requestedProject = flags.project || (['init', 'verify', 'inspect', 'gui', 'backends', 'recommend', 'languages'].includes(command)
      ? positionals[0]
      : command === 'profiles' ? profileDirectory
        : command === 'export' ? exportDirectory
          : command === 'engine' && ['plan', 'run', 'deploy', 'package'].includes(engineAction) ? (positionals[1] || '.') : '.');
    const projectRoot = resolveProject(cwd, requestedProject);
    if (command === 'roadmap') {
      if (positionals.length) throw new Error('usage: forge roadmap [--search TEXT] [--status all|complete|planned] [--domain 1..20] [--limit N] [--json]');
      const bounded = (name, fallback, minimum, maximum) => {
        if (flags[name] === undefined) return fallback;
        if (typeof flags[name] === 'boolean' || !/^[0-9]+$/.test(String(flags[name]))) throw new Error('--' + name + ' must be a whole number');
        const value = Number(flags[name]);
        if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error('--' + name + ' must be between ' + minimum + ' and ' + maximum);
        return value;
      };
      const result = readProductRoadmap({
        query: flags.search === undefined ? '' : flags.search,
        status: flags.status || 'all',
        domain: flags.domain === undefined ? null : bounded('domain', null, 1, 20),
        limit: bounded('limit', 1000, 1, 1000),
      });
      if (flags.json) writeJson(io, result);
      else {
        io.stdout.write('FORGE roadmap · ' + result.totalFeatures + ' features · ' + result.completedFeatures + ' implemented · ' + result.plannedFeatures + ' planned\n');
        io.stdout.write('Showing ' + result.returnedFeatures + ' of ' + result.matchedFeatures + ' matches' + (result.truncated ? ' (limit reached)' : '') + '\n');
        for (const group of result.domains) {
          io.stdout.write('\nDOMAIN ' + String(group.number).padStart(2, '0') + ' · ' + group.title + '\n');
          for (const feature of group.features) io.stdout.write('  ' + feature.featureId + '  ' + (feature.complete ? 'IMPLEMENTED' : 'PLANNED').padEnd(11) + feature.title + '\n');
        }
      }
      return 0;
    }
    if (command === 'recommend') {
      if (positionals.length > 1) throw new Error('usage: forge recommend [directory] [--json]');
      const result = createTaskRecommendations(projectRoot);
      if (flags.json) writeJson(io, result);
      else {
        io.stdout.write('FORGE next-step recommendations · ' + result.total + ' item(s)\n');
        for (const item of result.recommendations) {
          io.stdout.write('  ' + item.priority.toUpperCase().padEnd(8) + item.title + '\n');
          io.stdout.write('           ' + item.reason + '\n');
          io.stdout.write('           ' + item.actionLabel + ' → ' + item.route + '\n');
        }
        io.stdout.write('  Recommendations are advisory; no action was executed.\n');
      }
      return 0;
    }
    if (command === 'export') {
      const action = positionals.shift();
      let serialized;
      let filename;
      if (action === 'plan') {
        if (positionals.length > 1) throw new Error('usage: forge export plan [directory] [--profile quick|standard|release] [--output FILE]');
        const profile = flags.profile || 'standard';
        const parseExportInteger = (name, fallback, minimum, maximum) => {
          if (flags[name] === undefined) return fallback;
          if (typeof flags[name] === 'boolean' || !/^[0-9]+$/.test(String(flags[name]))) {
            throw new Error('--' + name + ' must be a whole number');
          }
          const value = Number(flags[name]);
          if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
            throw new Error('--' + name + ' must be between ' + minimum + ' and ' + maximum);
          }
          return value;
        };
        const timeoutSeconds = parseExportInteger('timeout', 120, 1, 1800);
        const retries = parseExportInteger('retries', 0, 0, 5);
        const concurrency = parseExportInteger('concurrency', 1, 1, 8);
        const only = flags.only === undefined ? null
          : typeof flags.only === 'string' ? flags.only.split(',').map((item) => item.trim()) : [];
        if (flags.format !== undefined && flags.format !== 'json') {
          throw new Error('Plan export currently supports only --format json.');
        }
        const plan = inferExecutionPlan(projectRoot, { profile, timeoutSeconds, retries, concurrency, only });
        serialized = serializeExecutionPlan(plan);
        filename = 'forge-execution-plan.json';
      } else if (action === 'trace') {
        const traceId = positionals.shift();
        if (typeof traceId !== 'string' || positionals.length > 1) {
          throw new Error('usage: forge export trace ID [directory] [--format json|csv|junit] [--output FILE]');
        }
        const format = flags.format || 'json';
        const trace = readExecutionTrace(projectRoot, traceId);
        serialized = serializeExecutionTrace(trace, format);
        filename = 'forge-execution-' + traceId + '.' + (format === 'junit' ? 'xml' : format);
      } else {
        throw new Error('usage: forge export <plan|trace>');
      }
      if (flags.output !== undefined && (typeof flags.output !== 'string' || !flags.output.trim())) {
        throw new Error('--output must be a non-empty file path or - for standard output.');
      }
      if (flags.output && flags.output !== '-') {
        const destination = path.resolve(projectRoot, flags.output);
        writeTextAtomic(destination, serialized);
        io.stdout.write('Exported ' + filename + ' to ' + destination + '\n');
      } else {
        io.stdout.write(serialized);
      }
      return 0;
    }
    if (command === 'profiles') {
      const action = positionals.shift();
      if (action === 'list') {
        if (positionals.length > 1) {
          throw new Error('usage: forge profiles list [directory] [--json]');
        }
        const profiles = listExecutionProfiles(projectRoot);
        if (flags.json) writeJson(io, { profiles, total: profiles.length });
        else {
          io.stdout.write('FORGE saved execution profiles · ' + profiles.length + '/50\n');
          for (const item of profiles) {
            io.stdout.write('  ' + item.name + ' · ' + item.profile + ' · ' + item.only.length
              + ' check(s) · ' + item.timeoutSeconds + 's · retries ' + item.retries
              + ' · workers ' + (item.concurrency || 1) + '\n');
            if (item.description) io.stdout.write('    ' + item.description + '\n');
          }
        }
        return 0;
      }
      if (action === 'save') {
        const name = positionals.shift();
        if (!name || positionals.length > 1) {
          throw new Error('usage: forge profiles save NAME [directory] [--profile quick|standard|release] [--timeout SECONDS] [--retries N] [--concurrency 1..8] [--only CHECK,...]');
        }
        const baseProfile = flags.profile || 'standard';
        const timeoutSeconds = Number(flags.timeout === undefined ? 120 : flags.timeout);
        const retries = Number(flags.retries === undefined ? 0 : flags.retries);
        const concurrency = Number(flags.concurrency === undefined ? 1 : flags.concurrency);
        if (typeof flags.timeout === 'boolean' || !Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 1800) {
          throw new Error('--timeout must be between 1 and 1800 seconds');
        }
        if (typeof flags.retries === 'boolean' || !Number.isSafeInteger(retries) || retries < 0 || retries > 3) {
          throw new Error('--retries must be between 0 and 3');
        }
        if (typeof flags.concurrency === 'boolean' || !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) {
          throw new Error('--concurrency must be between 1 and 8');
        }
        const plan = inferExecutionPlan(projectRoot, { profile: baseProfile, timeoutSeconds, retries, concurrency });
        const only = flags.only === undefined ? plan.checks.map((check) => check.name)
          : typeof flags.only === 'string' ? flags.only.split(',').map((item) => item.trim()) : [];
        const saved = saveExecutionProfile(projectRoot, {
          name,
          description: typeof flags.description === 'string' ? flags.description : '',
          profile: baseProfile,
          timeoutSeconds,
          retries,
          concurrency,
          only,
        }, { availableChecks: plan.checks.map((check) => check.name) });
        if (flags.json) writeJson(io, { profile: saved, saved: true });
        else io.stdout.write('Saved execution profile ' + saved.name + ' · ' + saved.only.length + ' discovered check(s)\n');
        return 0;
      }
      if (action === 'delete') {
        const name = positionals.shift();
        if (!name || positionals.length > 1) {
          throw new Error('usage: forge profiles delete NAME [directory]');
        }
        const result = deleteExecutionProfile(projectRoot, name);
        if (flags.json) writeJson(io, result);
        else io.stdout.write('Deleted execution profile ' + result.name + '\n');
        return 0;
      }
      if (action === 'run') {
        const name = positionals.shift();
        if (!name || positionals.length > 1) {
          throw new Error('usage: forge profiles run NAME [directory] [--approve] [--json]');
        }
        const saved = getExecutionProfile(projectRoot, name);
        const savedPlan = inferExecutionPlan(projectRoot, {
          profile: saved.profile,
          timeoutSeconds: saved.timeoutSeconds,
          retries: saved.retries,
          concurrency: saved.concurrency || 1,
          only: saved.only,
        });
        if (flags.approve !== undefined && flags.approve !== true) throw new Error('--approve does not accept a value.');
        if (savedPlan.approvalRequired && flags.approve !== true) {
          throw new Error('This workspace requires manual approval. Review the saved profile and rerun with --approve.');
        }
        const approval = flags.approve
          ? createApprovalReceipt({ actor: os.userInfo().username, method: 'cli-flag', scope: 'verification-run' })
          : null;
        const result = await runExecutionEngine({
          projectRoot,
          profile: saved.profile,
          timeoutSeconds: saved.timeoutSeconds,
          retries: saved.retries,
          concurrency: saved.concurrency || 1,
          only: saved.only,
          approval,
          source: 'cli-profile',
        });
        if (flags.json) writeJson(io, { profile: saved, execution: result });
        else {
          io.stdout.write('FORGE saved profile · ' + saved.name + ' · ' + result.status.toUpperCase() + '\n');
          io.stdout.write('  Checks: ' + result.evaluation.counts.passed + '/' + result.evaluation.counts.total + ' passed\n');
          io.stdout.write('  Quality score: ' + result.evaluation.score + '/100\n');
          io.stdout.write('  Trace: ' + result.traceId + '\n');
        }
        return result.status === 'passed' ? 0 : 1;
      }
      throw new Error('usage: forge profiles <list|save|run|delete>');
    }
    if (command === 'ai') {
      const action = positionals.shift();
      const modelPattern = /^(?!https?:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
      if (!['plan', 'infer', 'evaluate'].includes(action) || positionals.length > 0) {
        throw new Error('usage: forge ai <infer|evaluate|plan> --model MODEL [options]');
      }
      if (typeof flags.model !== 'string' || !modelPattern.test(flags.model)) {
        throw new Error('--model must name a valid local Ollama model');
      }
      const fetchImplementation = overrides.fetch || globalThis.fetch;
      const status = await getLocalAiStatus(fetchImplementation);
      if (status.status !== 'online' || !status.models.some((item) => item.name === flags.model)) {
        throw new Error('The selected model is not available from local Ollama at 127.0.0.1:11434');
      }
      const boundedInteger = (name, fallback, minimum, maximum) => {
        if (flags[name] === undefined) return fallback;
        if (typeof flags[name] === 'boolean' || !/^[0-9]+$/.test(String(flags[name]))) {
          throw new Error('--' + name + ' must be a whole number');
        }
        const value = Number(flags[name]);
        if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
          throw new Error('--' + name + ' must be between ' + minimum + ' and ' + maximum);
        }
        return value;
      };
      const boundedFloat = (name, minimum, maximum) => {
        if (flags[name] === undefined) return undefined;
        if (typeof flags[name] === 'boolean' || String(flags[name]).trim() === '') {
          throw new Error('--' + name + ' must be a number');
        }
        const value = Number(flags[name]);
        if (!Number.isFinite(value) || value < minimum || value > maximum) {
          throw new Error('--' + name + ' must be between ' + minimum + ' and ' + maximum);
        }
        return value;
      };
      if (action === 'infer') {
        if (typeof flags.prompt !== 'string' || !flags.prompt.trim() || flags.prompt.length > 32_000) {
          throw new Error('--prompt must contain 1–32000 characters');
        }
        const temperature = boundedFloat('temperature', 0, 2);
        const topP = boundedFloat('top-p', 0, 1);
        const inference = await runLocalInference({
          fetchImplementation,
          model: flags.model,
          prompt: flags.prompt,
          ...(typeof flags.system === 'string' ? { system: flags.system } : {}),
          ...(temperature === undefined ? {} : { temperature }),
          ...(topP === undefined ? {} : { topP }),
          ...(flags['max-tokens'] === undefined ? {} : { maxTokens: boundedInteger('max-tokens', 512, 1, 8192) }),
          timeoutMs: boundedInteger('timeout', 60, 1, 180) * 1000,
        });
        if (flags.json) writeJson(io, inference);
        else {
          io.stdout.write('FORGE local inference · ' + inference.model + ' · OLLAMA LOOPBACK\n');
          io.stdout.write('\n' + inference.response + '\n\n');
          io.stdout.write('  Duration: ' + inference.metrics.durationMs + ' ms\n');
          io.stdout.write('  Tokens: ' + (inference.metrics.promptTokens ?? '—') + ' prompt · '
            + (inference.metrics.generatedTokens ?? '—') + ' generated\n');
          io.stdout.write('  Throughput: ' + (inference.metrics.tokensPerSecond ?? '—') + ' tokens/s\n');
          io.stdout.write('  Local only: yes\n');
        }
        return 0;
      }
      if (action === 'evaluate') {
        if (typeof flags.cases !== 'string' || !flags.cases.trim()) {
          throw new Error('--cases must point to a JSON evaluation dataset');
        }
        const casesFile = path.resolve(projectRoot, flags.cases);
        const cases = readJson(casesFile, 'evaluation dataset');
        const evaluation = await evaluateLocalModel({
          fetchImplementation,
          model: flags.model,
          cases,
          minimumScore: boundedInteger('minimum-score', 100, 0, 100),
          concurrency: boundedInteger('concurrency', 1, 1, 4),
          timeoutMs: boundedInteger('timeout', 60, 1, 180) * 1000,
        });
        if (flags.json) writeJson(io, evaluation);
        else {
          io.stdout.write('FORGE model evaluation · ' + evaluation.model + ' · LOCAL OLLAMA\n');
          io.stdout.write('  Quality score: ' + evaluation.score + '/100 · gate ' + evaluation.verdict.toUpperCase() + '\n');
          io.stdout.write('  Cases: ' + evaluation.counts.passed + '/' + evaluation.counts.total + ' passed · '
            + evaluation.counts.failed + ' failed · ' + evaluation.counts.errors + ' errors\n');
          io.stdout.write('  Latency: avg ' + (evaluation.latency.averageMs ?? '—') + ' ms · P50 '
            + (evaluation.latency.p50Ms ?? '—') + ' ms · P95 ' + (evaluation.latency.p95Ms ?? '—') + ' ms\n');
          for (const item of evaluation.cases) {
            io.stdout.write('  ' + item.status.toUpperCase().padEnd(10) + item.id
              + ' · ' + item.durationMs + ' ms' + (item.error ? ' · ' + item.error : '') + '\n');
          }
          io.stdout.write('  Local only: yes · prompts and responses are not persisted\n');
        }
        return evaluation.qualityGate ? 0 : 1;
      }
      if (typeof flags.goal !== 'string' || !flags.goal.trim() || flags.goal.length > 4000) {
        throw new Error('--goal must contain 1–4000 characters');
      }
      const profile = flags.profile || 'standard';
      if (!['quick', 'standard', 'release'].includes(profile)) {
        throw new Error('--profile must be quick, standard or release');
      }
      const plan = inferExecutionPlan(projectRoot, { profile });
      const draft = await draftLocalExecutionPlan({
        fetchImplementation, model: flags.model, goal: flags.goal, profile, checks: plan.checks,
      });
      if (flags.json) writeJson(io, draft);
      else {
        io.stdout.write('FORGE AI plan draft · LOCAL OLLAMA · REVIEW REQUIRED\n');
        io.stdout.write('  Goal: ' + draft.goal + '\n');
        io.stdout.write('  Profile: ' + draft.profile + ' · Model: ' + draft.model + '\n');
        io.stdout.write('  Rationale: ' + draft.rationale + '\n');
        for (const check of draft.selectedChecks) {
          io.stdout.write('  CHECK  ' + check.name + ' · ' + check.adapter + ' · ' + check.command + ' ' + check.args.join(' ') + '\n');
        }
        for (const note of draft.riskNotes) io.stdout.write('  RISK   ' + note + '\n');
        io.stdout.write('  Not executed. Review the checks before running anything.\n');
      }
      return 0;
    }
    if (command === 'init') {
      if (positionals[0] && positionals[0] !== requestedProject) throw new Error('unexpected extra argument');
      return runInit(projectRoot, flags, io);
    }
    if (command === 'doctor') return runDoctor(projectRoot, flags, io, overrides.env || process.env, overrides.nodeVersion || process.versions.node);
    if (command === 'backends') {
      if (positionals.length > 1) throw new Error('forge backends accepts at most one project directory');
      return runBackends(projectRoot, flags, io);
    }
    if (command === 'config') return runConfig(projectRoot, positionals, flags, io);
    if (command === 'verify') {
      const controller = new globalThis.AbortController();
      const interrupt = () => {
        const reason = new Error('Verification interrupted by SIGINT.');
        reason.exitCode = 130;
        controller.abort(reason);
      };
      const terminate = () => {
        const reason = new Error('Verification interrupted by SIGTERM.');
        reason.exitCode = 143;
        controller.abort(reason);
      };
      const externalSignal = overrides.signal;
      const forwardExternalAbort = () => controller.abort(externalSignal.reason);
      if (externalSignal !== undefined) {
        if (!externalSignal || typeof externalSignal.aborted !== 'boolean'
          || typeof externalSignal.addEventListener !== 'function') {
          throw new TypeError('signal must be an AbortSignal');
        }
        if (externalSignal.aborted) controller.abort(externalSignal.reason);
        else externalSignal.addEventListener('abort', forwardExternalAbort, { once: true });
      }
      process.once('SIGINT', interrupt);
      process.once('SIGTERM', terminate);
      try {
        return await runVerify(projectRoot, flags, io, overrides.env || process.env, controller.signal);
      } finally {
        process.removeListener('SIGINT', interrupt);
        process.removeListener('SIGTERM', terminate);
        externalSignal?.removeEventListener('abort', forwardExternalAbort);
      }
    }
    if (command === 'engine') {
      const action = positionals.shift();
      const parseBoundedInteger = (name, fallback, minimum, maximum) => {
        if (flags[name] === undefined) return fallback;
        if (typeof flags[name] === 'boolean' || !/^[0-9]+$/.test(String(flags[name]))) {
          throw new Error('--' + name + ' must be a whole number');
        }
        const value = Number(flags[name]);
        if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
          throw new Error('--' + name + ' must be between ' + minimum + ' and ' + maximum);
        }
        return value;
      };
      if (action === 'plan') {
        if (positionals.length > 1) throw new Error('usage: forge engine plan [directory]');
        const plan = inferExecutionPlan(projectRoot, {
          profile: flags.profile || 'standard',
          timeoutSeconds: parseBoundedInteger('timeout', 120, 1, 1800),
          retries: parseBoundedInteger('retries', 0, 0, 5),
          concurrency: parseBoundedInteger('concurrency', 1, 1, 8),
          only: flags.only === undefined ? null : flags.only,
        });
        if (flags.json) writeJson(io, plan);
        else {
          io.stdout.write('FORGE Execution Engine · inferred ' + plan.total + ' check(s) · ' + plan.profile + ' profile · ' + plan.concurrency + ' worker(s)\n');
          for (const stage of plan.stages) io.stdout.write('  STAGE  ' + stage.id.padEnd(10) + stage.label + '\n');
          for (const check of plan.checks) io.stdout.write('  CHECK  ' + check.name + '  ' + check.command + ' ' + check.args.join(' ') + '\n');
        }
        return 0;
      }
      if (action === 'run') {
        if (positionals.length > 1) throw new Error('usage: forge engine run [directory] [--approve]');
        const controller = new globalThis.AbortController();
        const interrupt = () => controller.abort(new Error('Engine execution interrupted.'));
        process.once('SIGINT', interrupt);
        process.once('SIGTERM', interrupt);
        try {
          if (flags.approve !== undefined && flags.approve !== true) throw new Error('--approve does not accept a value.');
          const approval = flags.approve
            ? createApprovalReceipt({ actor: os.userInfo().username, method: 'cli-flag', scope: 'verification-run' })
            : null;
          const result = await runExecutionEngine({
            projectRoot,
            profile: flags.profile || 'standard',
            timeoutSeconds: parseBoundedInteger('timeout', 120, 1, 1800),
            retries: parseBoundedInteger('retries', 0, 0, 5),
            concurrency: parseBoundedInteger('concurrency', 1, 1, 8),
            only: flags.only === undefined ? null : flags.only,
            approval,
            signal: controller.signal,
            source: 'cli',
          });
          if (flags.json) writeJson(io, result);
          else {
            io.stdout.write('FORGE Execution Engine · ' + result.status.toUpperCase() + ' · ' + result.concurrency + ' worker(s)\n');
            io.stdout.write('  Checks: ' + result.evaluation.counts.passed + '/' + result.evaluation.counts.total + ' passed\n');
            io.stdout.write('  Quality score: ' + result.evaluation.score + '/100 · ' + result.evaluation.verdict + '\n');
            io.stdout.write('  Trace: ' + result.traceId + '\n');
            io.stdout.write('  Evidence: ' + (result.evidenceSaved ? 'saved' : 'warning') + '\n');
            if (result.traceWarning) io.stdout.write('  Trace warning: ' + result.traceWarning + '\n');
            if (result.evidenceWarning) io.stdout.write('  Evidence warning: ' + result.evidenceWarning + '\n');
          }
          return result.status === 'passed' ? 0 : result.status === 'cancelled' ? 130 : 1;
        } finally {
          process.removeListener('SIGINT', interrupt);
          process.removeListener('SIGTERM', interrupt);
        }
      }
      if (action === 'compare') {
        if (positionals.length !== 2) {
          throw new Error('usage: forge engine compare BASELINE_TRACE_ID CANDIDATE_TRACE_ID');
        }
        const comparison = compareExecutionTraces(projectRoot, positionals[0], positionals[1], {
          maxRegressions: parseBoundedInteger('max-regressions', 0, 0, 1000),
          maxScoreDrop: parseBoundedInteger('max-score-drop', 0, 0, 100),
          maxRuntimeIncreasePercent: parseBoundedInteger('max-runtime-increase-percent', 100, 0, 10000),
        });
        if (flags.json) writeJson(io, comparison);
        else {
          io.stdout.write('FORGE execution comparison · '
            + (comparison.gatePassed ? 'THRESHOLDS PASSED' : 'THRESHOLD REGRESSION') + '\n');
          io.stdout.write('  Baseline: ' + comparison.baseline.traceId + ' · '
            + comparison.baseline.score + '/100 · ' + comparison.baseline.status + '\n');
          io.stdout.write('  Candidate: ' + comparison.candidate.traceId + ' · '
            + comparison.candidate.score + '/100 · ' + comparison.candidate.status + '\n');
          io.stdout.write('  Score delta: ' + (comparison.scoreDelta > 0 ? '+' : '') + comparison.scoreDelta + '\n');
          io.stdout.write('  Runtime delta: ' + (comparison.durationDeltaMs > 0 ? '+' : '')
            + comparison.durationDeltaMs + ' ms · ' + (comparison.runtimeIncreasePercent === null ? '—' : comparison.runtimeIncreasePercent.toFixed(2) + '%') + '\n');
          io.stdout.write('  Thresholds: regressions ≤ ' + comparison.thresholds.maxRegressions
            + ' · score drop ≤ ' + comparison.thresholds.maxScoreDrop
            + ' · runtime increase ≤ ' + comparison.thresholds.maxRuntimeIncreasePercent + '%\n');
          for (const violation of comparison.thresholdViolations) {
            io.stdout.write('  THRESHOLD  ' + violation.detail + '\n');
          }
          io.stdout.write('  Regressions: ' + comparison.summary.regressions
            + ' · Improvements: ' + comparison.summary.improvements
            + ' · Added: ' + comparison.summary.added
            + ' · Removed: ' + comparison.summary.removed + '\n');
          for (const item of comparison.regressions) {
            io.stdout.write('  REGRESSION  ' + item.name + '  ' + item.previous.status + ' → ' + item.current.status + '\n');
          }
          for (const item of comparison.improvements) {
            io.stdout.write('  IMPROVEMENT ' + item.name + '  ' + item.previous.status + ' → ' + item.current.status + '\n');
          }
        }
        return comparison.gatePassed ? 0 : 1;
      }
      if (action === 'trace' || action === 'evaluate') {
        const traceId = positionals.shift();
        if (!traceId || positionals.length) throw new Error('usage: forge engine ' + action + ' TRACE_ID');
        const trace = readExecutionTrace(projectRoot, traceId);
        const result = action === 'evaluate' ? {
          traceId: trace.traceId,
          status: trace.status,
          evaluation: trace.evaluation,
        } : trace;
        if (flags.json) writeJson(io, result);
        else if (action === 'evaluate') {
          io.stdout.write('Evaluation ' + (trace.evaluation?.verdict || 'unavailable').toUpperCase()
            + ' · score ' + (trace.evaluation?.score ?? '—') + '/100\n');
        } else {
          io.stdout.write('Trace ' + trace.traceId + ' · ' + trace.status + ' · ' + trace.events.length + ' event(s)\n');
          for (const event of trace.events) {
            io.stdout.write('  ' + event.timestamp + '  ' + event.type + '\n');
          }
        }
        return trace.status === 'passed' || action === 'trace' ? 0 : 1;
      }
      if (action === 'verify-candidate') {
        if (positionals.length !== 1) throw new Error('usage: forge engine verify-candidate CANDIDATE_ID');
        const verification = await verifyReleaseCandidate(projectRoot, positionals[0]);
        if (flags.json) writeJson(io, verification);
        else {
          io.stdout.write('FORGE candidate verification · ' + (verification.valid ? 'VALID' : 'FAILED') + '\n');
          for (const check of verification.checks) {
            io.stdout.write('  ' + check.status.toUpperCase().padEnd(8) + check.id + ' — ' + check.detail + '\n');
          }
          io.stdout.write('  Signed: no · Published: no\n');
        }
        return verification.valid ? 0 : 1;
      }
      if (action === 'candidates') {
        if (positionals.length) throw new Error('usage: forge engine candidates');
        const candidates = listReleaseCandidates(projectRoot, 20);
        if (flags.json) writeJson(io, { candidates });
        else if (!candidates.length) io.stdout.write('No local release candidates have been built.\n');
        else {
          io.stdout.write('FORGE local release candidates\n');
          for (const candidate of candidates) {
            io.stdout.write('  ' + candidate.package.version + '  ' + candidate.candidateId + '  '
              + candidate.generatedAt + '\n');
            for (const artifact of candidate.artifacts) {
              io.stdout.write('    ' + artifact.name + '  SHA-256 ' + artifact.sha256 + '\n');
            }
            io.stdout.write('    Signed: no · Published: no · ' + candidate.outputDirectory + '\n');
          }
        }
        return 0;
      }
      if (action === 'package') {
        if (positionals.length > 1) throw new Error('usage: forge engine package [directory] --confirm [--no-deb]');
        if (flags.confirm !== true) {
          const plan = createReleaseCandidatePlan(projectRoot);
          if (flags.json) writeJson(io, plan);
          else {
            io.stdout.write('FORGE release candidate · ' + (plan.ready ? 'READY TO BUILD' : 'BLOCKED') + '\n');
            for (const check of plan.checks) {
              io.stdout.write('  ' + check.status.toUpperCase().padEnd(8) + check.label + ' — ' + check.detail + '\n');
            }
            io.stdout.write('No artifacts were built. Review the checks, then pass --confirm.\n');
          }
          return plan.ready ? 2 : 1;
        }
        const result = await buildReleaseCandidate(projectRoot, {
          confirmed: true,
          includeDebian: flags['no-deb'] !== true,
        });
        if (flags.json) writeJson(io, result);
        else {
          io.stdout.write('FORGE release candidate built · ' + result.package.version + '\n');
          io.stdout.write('  Source commit: ' + result.source.commit + '\n');
          io.stdout.write('  Output: ' + result.outputDirectory + '\n');
          for (const artifact of result.artifacts) {
            io.stdout.write('  ' + artifact.format + '  ' + artifact.name + '  SHA-256 ' + artifact.sha256 + '\n');
          }
          io.stdout.write('  Signed: no · Published: no\n');
          io.stdout.write('  The signed release and APT Pages gates remain protected and separate.\n');
        }
        return 0;
      }
      if (action === 'deploy') {
        if (positionals.length > 1) throw new Error('usage: forge engine deploy [directory] --dry-run');
        if (flags['dry-run'] !== true) throw new Error('deployment is preflight-only locally; pass --dry-run and use the protected GitHub Release workflow to publish');
        const plan = createDeploymentPlan(projectRoot);
        if (flags.json) writeJson(io, plan);
        else {
          io.stdout.write('FORGE deployment preflight · ' + (plan.ready ? 'READY' : 'BLOCKED') + '\n');
          io.stdout.write('  Release version: ' + (plan.releaseVersion || 'invalid') + '\n');
          for (const check of plan.checks) io.stdout.write('  ' + check.status.toUpperCase().padEnd(8) + check.label + ' — ' + check.detail + '\n');
          io.stdout.write('  Deployment targets:\n');
          for (const target of plan.targets || []) {
            io.stdout.write('    ' + target.status.toUpperCase().padEnd(8) + target.name
              + ' · ' + target.readyGateCount + '/' + target.gateCount + ' local gates ready\n');
            for (const gate of [...target.blockers, ...target.pending]) {
              io.stdout.write('      - ' + gate.status.toUpperCase() + ' ' + gate.label + ' — ' + gate.detail + '\n');
            }
          }
          io.stdout.write('  Publish performed: no\n');
        }
        return plan.ready ? 0 : 1;
      }
      throw new Error('usage: forge engine <plan|run|trace|evaluate|compare|deploy|package|candidates|verify-candidate>');
    }
    if (command === 'credentials') return await runCredentials(positionals, flags, projectRoot, io, overrides);
    if (command === 'files') {
      const action = positionals.shift();
      if (action === 'list') {
        const directory = positionals.shift() || '';
        if (positionals.length) throw new Error('usage: forge files list [DIRECTORY] [--json]');
        const result = workspaceDirectoryListing(projectRoot, directory);
        if (flags.json) writeJson(io, result);
        else {
          io.stdout.write('FORGE workspace files · ' + (result.path || '.') + '\n');
          for (const entry of result.directories) io.stdout.write('  [DIR]  ' + entry.path + '\n');
          for (const entry of result.files) io.stdout.write('  [FILE] ' + entry.path + '  ' + entry.size + ' bytes\n');
          if (result.truncated) io.stdout.write('  Showing the first 150 directories and 250 files.\n');
        }
        return 0;
      }
      if (action === 'read') {
        const target = positionals.shift();
        if (!target || positionals.length) throw new Error('usage: forge files read PATH [--json]');
        const file = readWorkspaceTextFile(projectRoot, target);
        if (flags.json) writeJson(io, file);
        else io.stdout.write(file.content);
        return 0;
      }
      if (action === 'preview' || action === 'write') {
        const target = positionals.shift();
        const contentFile = flags['content-file'];
        if (!target || positionals.length || typeof contentFile !== 'string' || !contentFile.trim()) {
          throw new Error('usage: forge files ' + action + ' PATH --content-file FILE'
            + (action === 'write' ? ' --expected-sha HASH --apply' : ''));
        }
        const proposed = readBoundedText(path.resolve(cwd, contentFile), 512 * 1024);
        if (proposed === null) throw new Error('The content file is missing, not regular text, or exceeds 512 KiB.');
        const current = readWorkspaceTextFile(projectRoot, target);
        if (action === 'preview') {
          if (flags['expected-sha'] !== undefined && flags['expected-sha'] !== current.sha256) {
            throw new Error('The original file changed. Re-open it and generate a new preview.');
          }
          const diff = createTextDiff(current.content, proposed, current.path);
          const result = { path: current.path, originalSha256: current.sha256, ...diff };
          if (flags.json) writeJson(io, result);
          else io.stdout.write(result.diff + '\n');
          return 0;
        }
        if (flags.apply !== true) {
          throw new Error('No file was changed. Review forge files preview first, then pass --expected-sha HASH --apply.');
        }
        if (typeof flags['expected-sha'] !== 'string') {
          throw new Error('Saving requires --expected-sha from the reviewed original file.');
        }
        const saved = saveWorkspaceTextFile(projectRoot, target, proposed, flags['expected-sha']);
        const result = { saved: true, file: saved };
        if (flags.json) writeJson(io, result);
        else io.stdout.write('Saved ' + saved.path + ' · SHA-256 ' + saved.sha256 + '\n');
        return 0;
      }
      throw new Error('usage: forge files <list|read|preview|write>');
    }
    if (command === 'languages') {
      if (positionals.length > 1) throw new Error('usage: forge languages [directory] [--json]');
      const report = scanProjectLanguages(projectRoot);
      if (flags.json) writeJson(io, report);
      else {
        io.stdout.write('FORGE language composition · ' + report.sourceFiles + ' source file(s) · ' + report.sourceBytes + ' bytes\n');
        for (const language of report.languages) {
          const percentage = language.percentage.toFixed(1).padStart(5) + '%';
          const adapter = language.verificationAdapter
            ? ' · adapter ' + (language.verificationAdapter.available ? 'ready' : 'unavailable')
              + ' (' + language.verificationAdapter.checks.length + ' checks)'
            : '';
          io.stdout.write('  ' + language.name.padEnd(14) + percentage + ' · ' + language.files
            + ' file(s) · ' + language.bytes + ' bytes' + adapter + '\n');
        }
        io.stdout.write('  Python and Rust adapters run real project checks when their manifests are detected.\n');
        if (report.truncated) io.stdout.write('  Scan reached a safety limit; percentages describe the scanned source files only.\n');
      }
      return 0;
    }
    if (command === 'inspect') return runInspect(projectRoot, flags, io);
    if (command === 'gui') {
      await (overrides.startGui || startGui)({ projectRoot, port: flags.port, stdout: io.stdout });
      return 0;
    }
    if (command === 'trace') {
      const action = positionals.shift();
      if (action === 'list') return listTraces(projectRoot, flags, io);
      if (action === 'prune') {
        let keep = Number(flags.keep);
        if (flags.keep === undefined) {
          const configFile = path.join(projectRoot, '.forge', 'config.json');
          const config = existsSync(configFile) ? readJson(configFile, '.forge/config.json') : {};
          keep = config.version === 2 && Number.isSafeInteger(config.retention?.maxEvents)
            ? config.retention.maxEvents
            : 5000;
        }
        const result = { command: 'trace prune', ...pruneEvidence(projectRoot, keep) };
        if (flags.json) writeJson(io, result);
        else io.stdout.write(`Pruned ${result.removed} event(s); retained ${result.retained} of ${result.total}.\n`);
        return 0;
      }
      throw new Error('usage: forge trace <list|prune>');
    }
    if (command === 'guard') return runGuard(positionals, flags, projectRoot, io);
    if (command === 'container' && positionals[0] === 'manifest') return runContainerManifest(positionals, flags, projectRoot, io, overrides.containerManifestRunner);
    if (command === 'container') return runContainer(positionals, flags, projectRoot, io, overrides.containerSignatureRunner);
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
