import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { createGuiAuth } from './gui-auth.js';
import { createVerificationPlan } from './verify.js';
import { discoverVerificationHooks } from './hooks.js';
import { createApprovalReceipt } from './approval.js';
import { runExecutionEngine, inferExecutionPlan, listExecutionTraces, readExecutionTrace, compareExecutionTraces, createDeploymentPlan, createReleaseCandidatePlan, buildReleaseCandidate, listReleaseCandidates, verifyReleaseCandidate } from './engine/index.js';
import { createDefaultPolicy, evaluateToolPolicy, isToolPattern, normalizePolicy } from './policy.js';
import { draftLocalExecutionPlan } from './ai.js';
import { getLocalInferenceStatus, runLocalInference } from './inference.js';
import { evaluateLocalModel } from './evaluation.js';
import { createTaskRecommendations } from './recommendations.js';
import { fetchGitHubDeploymentStatuses } from './github-deployments.js';
import { readProductRoadmap } from './roadmap.js';
import { listExecutionProfiles, getExecutionProfile, saveExecutionProfile, deleteExecutionProfile } from './profiles.js';
import { serializeExecutionPlan, serializeExecutionTrace } from './exports.js';
import { getProjectResourceBudget, updateProjectResourceBudget } from './resource-budget.js';
import {
  DEFAULT_VERIFICATION_ENVIRONMENT, getProjectEnvironmentAllowlist,
  updateProjectEnvironmentAllowlist,
} from './execution-environment.js';
import { applyVerificationManifest } from './engine/manifest.js';
import { selectVerificationSteps } from './verification-manifest.js';
import { checkForUpdates, applyUpdate } from './update.js';

const PACKAGE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_GUI_ROOT = path.join(PACKAGE_ROOT, 'ui');
const BUILT_GUI_ROOT = path.join(PACKAGE_ROOT, 'build', 'ui');

function isRegularFile(file) {
  try {
    const info = lstatSync(file);
    return info.isFile() && !info.isSymbolicLink();
  } catch (cause) {
    if (cause?.code === 'ENOENT') return false;
    throw cause;
  }
}

function resolveGuiRoot(override) {
  const selected = override === undefined
    ? (isRegularFile(path.join(BUILT_GUI_ROOT, 'asset-manifest.json')) ? BUILT_GUI_ROOT : SOURCE_GUI_ROOT)
    : override;
  if (typeof selected !== 'string' || !selected.trim()) {
    throw new TypeError('GUI asset directory must be a non-empty path.');
  }
  const resolved = path.resolve(selected);
  const info = lstatSync(resolved);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('FORGE dashboard assets must be served from a real directory.');
  }
  return resolved;
}
const FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/assets/dashboard.css', ['assets/dashboard.css', 'text/css; charset=utf-8']],
  ['/assets/dashboard.js', ['assets/dashboard.js', 'text/javascript; charset=utf-8']],
  ['/assets/forge-mark.svg', ['assets/forge-mark.svg', 'image/svg+xml']],
]);
const APP_ROUTES = new Set([
  '/overview', '/readiness', '/planner', '/execution', '/traces', '/deployments',
  '/guardrails', '/activity', '/files', '/scripts', '/profiles', '/cli', '/python', '/assistant',
  '/installations', '/updates', '/credentials', '/settings', '/evaluation',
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
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  if (method === 'HEAD') response.end();
  else response.end(payload);
}

function publicErrorMessage(cause, fallback = 'The request could not be completed.') {
  if (!cause || typeof cause.message !== 'string') return fallback;
  const message = cause.message.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const hasSafeClientShape = cause.clientMessage === true
    || (Number.isInteger(cause.statusCode) && cause.statusCode >= 400 && cause.statusCode < 500)
    || /\b(?:must|unsupported|invalid|incorrect|different|blocked|requires?|confirmation|verification|evaluation|not found|cannot|not allowed|expected|exceeds|too many|select|unknown|missing|already|unavailable)\b/i.test(message);
  const exposesPath = /(?:^|[\s'"(])(?:\/(?:home|tmp|etc|var|Users|opt|root)\/|[A-Za-z]:\\)/i.test(message);
  const exposesSystemError = /\b(?:ENOENT|EACCES|ELOOP|EPERM|EBUSY|EMFILE|ENFILE):/i.test(message);
  if (!hasSafeClientShape || !message || message.length > 512 || exposesPath || exposesSystemError) {
    return fallback;
  }
  return message;
}

function safeLogField(value, maxLength = 512) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, maxLength);
}

function safeRequestPath(requestUrl) {
  const raw = typeof requestUrl === 'string' ? requestUrl : '/';
  const pathname = raw.split('?', 1)[0];
  const safe = safeLogField(pathname, 256);
  return safe.startsWith('/') ? safe : '/[invalid]';
}

function logInternalError(event, cause) {
  console.error(JSON.stringify({
    scope: 'FORGE GUI',
    event: safeLogField(event, 64),
    errorType: safeLogField(cause instanceof Error ? cause.name : 'UnknownError', 64),
    message: safeLogField(cause instanceof Error ? cause.message : 'Unknown failure'),
  }));
}

function logRequestFailure(method, requestUrl, cause) {
  console.error(JSON.stringify({
    scope: 'FORGE GUI',
    event: 'request_failed',
    method: safeLogField(method, 16),
    path: safeRequestPath(requestUrl),
    errorType: safeLogField(cause instanceof Error ? cause.name : 'UnknownError', 64),
    message: safeLogField(cause instanceof Error ? cause.message : 'Unknown failure'),
  }));
}

function requestError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.clientMessage = true;
  return error;
}

async function readJsonRequest(request, maxBytes = 4096) {
  const contentType = String(request.headers['content-type'] || '');
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw requestError(415, 'Content-Type must be application/json.');
  }
  const declaredLength = Number(request.headers['content-length'] || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw requestError(413, 'JSON request exceeds the ' + maxBytes + ' byte limit.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw requestError(413, 'JSON request exceeds the ' + maxBytes + ' byte limit.');
    chunks.push(chunk);
  }
  if (!size) throw requestError(400, 'A JSON verification request is required.');
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('request body must be a JSON object');
    }
    return value;
  } catch (cause) {
    if (cause.statusCode) throw cause;
    throw requestError(400, 'Invalid JSON verification request: ' + cause.message);
  }
}

const WORKSPACE_IGNORED_DIRECTORIES = new Set([
  '.git', '.forge', 'node_modules', 'vendor', '.venv', 'venv', '__pycache__',
  'dist', 'build', 'coverage', 'target', '.next', '.cache', '.turbo', 'out',
  '.ssh', '.gnupg', '.aws', '.azure',
]);
const WORKSPACE_MAX_FILE_BYTES = 512 * 1024;
const WORKSPACE_MAX_EDIT_BYTES = 512 * 1024;

function isSensitiveWorkspaceName(name) {
  const lower = String(name).toLowerCase();
  return lower === '.env' || lower.startsWith('.env.')
    || ['.npmrc', '.pypirc', '.netrc', 'id_rsa', 'id_ed25519'].includes(lower)
    || /(^|[._-])(secret|secrets|token|tokens|credential|credentials|private[-_]?key|access[-_]?token|client[-_]?secret)([._-]|$)/i.test(lower)
    || /\.(pem|key|p12|pfx|keystore)$/i.test(lower);
}

function safeWorkspaceRelativePath(projectRoot, suppliedPath, { allowRoot = false } = {}) {
  if (typeof suppliedPath !== 'string' || suppliedPath.length > 2048 || suppliedPath.includes('\0')) {
    throw requestError(400, 'Workspace path must be a relative path under the selected project.');
  }
  if (path.isAbsolute(suppliedPath) || /^[A-Za-z]:/.test(suppliedPath)) {
    throw requestError(400, 'Absolute paths are not accepted by the workspace file explorer.');
  }
  const rawSegments = suppliedPath.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.some((segment) => segment === '.' || segment === '..')) {
    throw requestError(403, 'Relative traversal components are not accepted by the workspace file explorer.');
  }
  const normalizedInput = rawSegments.join(path.sep);
  const candidate = path.resolve(projectRoot, normalizedInput || '.');
  const relative = path.relative(projectRoot, candidate);
  if (relative === '' && !allowRoot) throw requestError(400, 'Select a file or directory inside the workspace.');
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw requestError(403, 'Workspace path escapes the selected project directory.');
  }
  const segments = relative ? relative.split(path.sep) : [];
  let current = projectRoot;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment || segment === '.' || segment === '..'
      || WORKSPACE_IGNORED_DIRECTORIES.has(segment.toLowerCase())
      || isSensitiveWorkspaceName(segment)) {
      throw requestError(403, 'This workspace path is hidden or restricted by the local file safety policy.');
    }
    current = path.join(current, segment);
    let info;
    try {
      info = lstatSync(current);
    } catch (cause) {
      if (cause?.code === 'ENOENT') throw requestError(404, 'Workspace path does not exist.');
      throw cause;
    }
    if (info.isSymbolicLink()) {
      throw requestError(403, 'Symbolic links are not followed by the workspace file explorer.');
    }
    if (index < segments.length - 1 && !info.isDirectory()) {
      throw requestError(400, 'A parent component of the workspace path is not a directory.');
    }
  }
  return { absolutePath: candidate, relativePath: relative, segments };
}

export function workspaceDirectoryListing(projectRoot, suppliedPath = '') {
  const selected = safeWorkspaceRelativePath(projectRoot, suppliedPath, { allowRoot: true });
  const info = lstatSync(selected.absolutePath);
  if (!info.isDirectory()) throw requestError(400, 'Select a directory to browse its contents.');
  const entries = readdirSync(selected.absolutePath, { withFileTypes: true });
  const directories = [];
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') && !['.github', '.vscode'].includes(entry.name)) continue;
    if (WORKSPACE_IGNORED_DIRECTORIES.has(entry.name.toLowerCase()) || isSensitiveWorkspaceName(entry.name)) continue;
    const relative = path.join(selected.relativePath, entry.name);
    const absolute = path.join(selected.absolutePath, entry.name);
    let details;
    try { details = lstatSync(absolute); } catch { continue; }
    if (details.isSymbolicLink()) continue;
    if (details.isDirectory()) {
      directories.push({ name: entry.name, path: relative.split(path.sep).join('/'), kind: 'directory' });
    } else if (details.isFile()) {
      files.push({
        name: entry.name,
        path: relative.split(path.sep).join('/'),
        kind: 'file',
        size: details.size,
        extension: path.extname(entry.name).toLowerCase(),
        modifiedAt: details.mtime.toISOString(),
        editable: details.size <= WORKSPACE_MAX_FILE_BYTES,
      });
    }
  }
  const compare = (left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
  directories.sort(compare);
  files.sort(compare);
  const parentPath = selected.relativePath ? path.dirname(selected.relativePath) : null;
  return {
    path: selected.relativePath.split(path.sep).join('/'),
    parent: parentPath === '.' ? '' : parentPath?.split(path.sep).join('/') ?? null,
    directories: directories.slice(0, 150),
    files: files.slice(0, 250),
    truncated: directories.length > 150 || files.length > 250,
  };
}

export function readWorkspaceTextFile(projectRoot, suppliedPath) {
  const selected = safeWorkspaceRelativePath(projectRoot, suppliedPath);
  if (isSensitiveWorkspaceName(path.basename(selected.absolutePath))) {
    throw requestError(403, 'This file is hidden by the local file safety policy.');
  }
  const descriptor = openSync(selected.absolutePath,
    constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile()) throw requestError(400, 'Only regular text files can be opened.');
    if (info.size > WORKSPACE_MAX_FILE_BYTES) {
      throw requestError(413, 'File exceeds the 512 KiB preview/edit limit.');
    }
    const contentBuffer = readFileSync(descriptor);
    if (contentBuffer.includes(0)) throw requestError(415, 'Binary files cannot be opened in the text editor.');
    const content = contentBuffer.toString('utf8');
    if (!Buffer.from(content, 'utf8').equals(contentBuffer)) {
      throw requestError(415, 'File is not valid UTF-8 text.');
    }
    return {
      path: selected.relativePath.split(path.sep).join('/'),
      content,
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
      mode: info.mode & 0o777,
      sha256: createHash('sha256').update(contentBuffer).digest('hex'),
      extension: path.extname(selected.absolutePath).toLowerCase(),
    };
  } finally {
    closeSync(descriptor);
  }
}

export function createTextDiff(before, after, relativePath) {
  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix += 1;
  const removed = oldLines.slice(prefix, oldLines.length - suffix);
  const added = newLines.slice(prefix, newLines.length - suffix);
  const contextBefore = oldLines.slice(Math.max(0, prefix - 3), prefix);
  const contextAfter = suffix ? oldLines.slice(oldLines.length - suffix, oldLines.length - suffix + 3) : [];
  const lines = [
    '--- a/' + relativePath,
    '+++ b/' + relativePath,
    '@@ -' + Math.max(1, prefix + 1) + ',' + removed.length + ' +' + Math.max(1, prefix + 1) + ',' + added.length + ' @@',
    ...contextBefore.map((line) => ' ' + line),
    ...removed.map((line) => '-' + line),
    ...added.map((line) => '+' + line),
    ...contextAfter.map((line) => ' ' + line),
  ];
  return {
    diff: lines.join('\n'),
    changedLines: removed.length + added.length,
    removedLines: removed.length,
    addedLines: added.length,
    unchanged: removed.length === 0 && added.length === 0,
    oldLineCount: oldLines.length,
    newLineCount: newLines.length,
  };
}

export function saveWorkspaceTextFile(projectRoot, suppliedPath, content, expectedSha256) {
  if (typeof content !== 'string') {
    throw requestError(400, 'Edited content must be UTF-8 text.');
  }
  if (content.includes(String.fromCharCode(0))) {
    throw requestError(415, 'NUL bytes are not accepted in editable text files.');
  }
  if (Buffer.byteLength(content, 'utf8') > WORKSPACE_MAX_EDIT_BYTES) {
    throw requestError(413, 'Edited text must not exceed 512 KiB.');
  }
  if (!/^[a-f0-9]{64}$/i.test(String(expectedSha256 || ''))) {
    throw requestError(400, 'A valid SHA-256 version of the original file is required.');
  }
  const current = readWorkspaceTextFile(projectRoot, suppliedPath);
  if (current.sha256 !== expectedSha256.toLowerCase()) {
    throw requestError(409, 'This file changed after it was opened. Re-open it and review the latest version before saving.');
  }
  const selected = safeWorkspaceRelativePath(projectRoot, suppliedPath);
  const target = selected.absolutePath;
  const temporary = target + '.' + process.pid + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, content, {
      encoding: 'utf8',
      mode: current.mode || 0o600,
      flag: 'wx',
    });
    renameSync(temporary, target);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* Preserve the original write error. */ }
    throw cause;
  }
  return readWorkspaceTextFile(projectRoot, suppliedPath);
}

function writeLocalJson(projectRoot, relativePath, value) {
  const directory = path.dirname(path.join(projectRoot, relativePath));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const directoryInfo = lstatSync(directory);
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
    throw new Error('FORGE state directory must be a real directory.');
  }
  const target = path.join(projectRoot, relativePath);
  try {
    const before = lstatSync(target);
    if (before.isSymbolicLink() || !before.isFile()) {
      throw new Error('FORGE state file must be a regular file.');
    }
  } catch (cause) {
    if (cause?.code !== 'ENOENT') throw cause;
  }
  const temporary = target + '.' + process.pid + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    });
    renameSync(temporary, target);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* Preserve the original write error. */ }
    throw cause;
  }
}

function createGuiPlan(projectRoot, options = {}) {
  const profile = options.profile === undefined ? 'standard' : options.profile;
  const timeoutSeconds = options.timeoutSeconds === undefined ? 120 : options.timeoutSeconds;
  const retries = options.retries === undefined ? 0 : options.retries;
  const concurrency = options.concurrency === undefined ? 1 : options.concurrency;
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 1800) {
    throw new Error('timeout must be an integer between 1 and 1800 seconds');
  }
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 3) {
    throw new Error('retries must be an integer between 0 and 3');
  }
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new Error('concurrency must be an integer between 1 and 8');
  }
  const detectedPlan = createVerificationPlan(projectRoot, { profile });
  const manifest = applyVerificationManifest(projectRoot, detectedPlan.steps);
  const plan = { ...detectedPlan, steps: manifest.steps, manifest };
  const hooks = discoverVerificationHooks(projectRoot, { timeoutSeconds });
  let steps = plan.steps;
  let selectedChecks = null;
  if (options.only !== undefined && options.only !== null) {
    if (typeof options.only !== 'string' || !options.only.trim() || options.only.length > 2048) {
      throw new Error('only must be a non-empty comma-separated check list under 2 KiB');
    }
    selectedChecks = [...new Set(options.only.split(',').map((name) => name.trim()))];
    if (selectedChecks.some((name) => !name)) throw new Error('selected checks contain an empty name');
    if (selectedChecks.length > 100) throw new Error('no more than 100 checks can be selected');
    const available = new Set(plan.steps.map((step) => step.name));
    const unknown = selectedChecks.filter((name) => !available.has(name));
    if (unknown.length) {
      throw new Error('unknown check(s): ' + unknown.join(', ') + '. Available: ' + [...available].join(', '));
    }
    steps = selectVerificationSteps(plan.steps, selectedChecks);
  }
  const resourceBudget = getProjectResourceBudget(projectRoot);
  if (steps.length + hooks.total > resourceBudget.maxChecksPerRun) {
    throw new Error('selected checks and hooks exceed this project budget of ' + resourceBudget.maxChecksPerRun + ' total steps.');
  }
  const executeArgs = ['forge', 'verify', '.', '--profile', profile];
  if (timeoutSeconds !== 120) executeArgs.push('--timeout', String(timeoutSeconds));
  if (retries > 0) executeArgs.push('--retries', String(retries));
  if (concurrency > 1) executeArgs.push('--concurrency', String(concurrency));
  if (selectedChecks) executeArgs.push('--only', selectedChecks.join(','));
  const payload = {
    project: projectRoot,
    profile: plan.profile,
    dryRun: true,
    timeoutSeconds,
    timeoutMs: timeoutSeconds * 1000,
    retries,
    concurrency,
    total: steps.length,
    totalHooks: hooks.total,
    selectedChecks,
    selectionMode: selectedChecks ? 'manual' : null,
    manifest: {
      applied: manifest.applied,
      path: manifest.path,
      checkCount: plan.steps.length,
    },
    prerequisiteChecks: selectedChecks
      ? steps.filter((step) => !selectedChecks.includes(step.name)).map((step) => step.name)
      : [],
    approvalRequired: hooks.requireApproval === true,
    hooks: {
      preVerification: hooks.preVerification.map(({ name, scriptName, command, args }) => ({ name, scriptName, command, args })),
      postVerification: hooks.postVerification.map(({ name, scriptName, command, args }) => ({ name, scriptName, command, args })),
    },
    executeCommand: executeArgs.join(' '),
    checks: steps.map((step) => ({
      adapter: step.adapter,
      name: step.name,
      command: step.command,
      args: step.args,
      timeoutMs: timeoutSeconds * 1000 || step.timeoutMs || 120000,
      retryBudget: retries,
      enabled: step.enabled !== false,
      ...(step.skipReason ? { skipReason: step.skipReason } : {}),
      ...(step.condition ? { condition: step.condition } : {}),
      ...(step.runWhen ? { runWhen: { ...step.runWhen } } : {}),
      ...(step.dependsOn?.length ? { dependsOn: [...step.dependsOn] } : {}),
    })),
  };
  return { plan: payload, steps, profile, timeoutMs: timeoutSeconds * 1000, retries, concurrency, hooks };
}

function publicRun(run) {
  const checks = run.checks.map((check) => ({
    name: check.name,
    status: check.status,
    durationMs: check.durationMs || 0,
    attempts: check.attempts || 0,
    retryCount: check.retryCount || 0,
    exitCode: check.exitCode ?? null,
    errorCode: check.errorCode || null,
    ...(check.error ? { error: check.error } : {}),
  }));
  const completed = checks.filter((check) => ['passed', 'failed', 'error', 'cancelled', 'skipped'].includes(check.status)).length;
  return {
    id: run.id,
    status: run.status,
    profile: run.profile,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    correlationId: run.id,
    total: checks.length,
    completed,
    passed: checks.filter((check) => check.status === 'passed').length,
    failed: checks.filter((check) => check.status === 'failed').length,
    errors: checks.filter((check) => check.status === 'error').length,
    activeCheck: run.activeCheck,
    activeChecks: run.activeChecks || [],
    concurrency: run.concurrency || 1,
    hooks: {
      preVerification: (run.hooks?.preVerification || []).map(({ name, scriptName, command, args }) => ({ name, scriptName, command, args })),
      postVerification: (run.hooks?.postVerification || []).map(({ name, scriptName, command, args }) => ({ name, scriptName, command, args })),
    },
    hookStages: run.hookStages || {},
    ...(run.approval ? { approval: run.approval } : {}),
    checks,
    evidenceSaved: run.evidenceSaved,
    kind: run.kind || 'verification',
    ...(run.scriptName ? { scriptName: run.scriptName } : {}),
    ...(run.traceId ? { traceId: run.traceId } : {}),
    ...(run.evaluation ? { evaluation: run.evaluation } : {}),
    ...(run.traceWarning ? { traceWarning: run.traceWarning } : {}),
    ...(run.evidenceWarning ? { evidenceWarning: run.evidenceWarning } : {}),
    ...(run.error ? { error: run.error } : {}),
  };
}

const GUI_CLI_ACTIONS = Object.freeze([
  { id: 'doctor', label: 'Runtime diagnostics', description: 'Inspect Node.js, operating system and local runtime readiness.' },
  { id: 'inspect', label: 'Workspace inspection', description: 'Audit the selected workspace and its project manifests.' },
  { id: 'backends', label: 'Detected verification adapters', description: 'List project-aware checks for a selected profile.' },
  { id: 'languages', label: 'Language composition', description: 'Report source-language percentages and the Python/Rust verification adapter coverage.' },
  { id: 'engine-plan', label: 'Infer execution plan', description: 'Build the execution plan without running checks.' },
  { id: 'engine-run', label: 'Run execution engine', description: 'Execute selected project checks and write a trace; explicit confirmation required.' },
  { id: 'engine-deploy', label: 'Deployment preflight', description: 'Inspect release and APT gates without publishing.' },
  { id: 'trace-list', label: 'List execution traces', description: 'Read recent local execution evidence.' },
  { id: 'policy-show', label: 'Show guardrail policy', description: 'Display the active local allow/deny policy.' },
  { id: 'policy-evaluate', label: 'Evaluate a tool policy', description: 'Check whether one tool is permitted by local policy.' },
]);

function createCliOutputCapture(maximumBytes = 1024 * 1024) {
  let output = '';
  let bytes = 0;
  let truncated = false;
  return {
    write(chunk) {
      const value = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      const remaining = maximumBytes - bytes;
      if (remaining <= 0) {
        truncated = true;
        return false;
      }
      const encoded = Buffer.from(value, 'utf8');
      if (encoded.length > remaining) {
        output += encoded.subarray(0, remaining).toString('utf8');
        bytes = maximumBytes;
        truncated = true;
        return false;
      }
      output += value;
      bytes += encoded.length;
      return true;
    },
    read() {
      return { output, truncated };
    },
  };
}

export async function getLocalAiStatus(fetchImplementation = globalThis.fetch) {
  return getLocalInferenceStatus(fetchImplementation);
}

const ACTIVE_RUN_STATUSES = new Set(['queued', 'running', 'cancelling']);

export function createGuiServer(projectRoot, options = {}) {
  const guiRoot = resolveGuiRoot(options.guiRoot);
  const fetchImplementation = typeof options.fetch === 'function' ? options.fetch : globalThis.fetch;
  const readUpdateStatus = options.checkForUpdates || checkForUpdates;
  const executeUpdate = options.applyUpdate || applyUpdate;
  const launchRoot = path.resolve(projectRoot || process.cwd());
  let root = launchRoot;
  let workspaceWarning = null;
  const auth = createGuiAuth({
    stateDirectory: options.stateDirectory,
    workspacePath: launchRoot,
  });
  const savedSettings = auth.getSettings();
  try {
    const savedInfo = lstatSync(savedSettings.workspacePath);
    if (savedInfo.isSymbolicLink() || !savedInfo.isDirectory()) {
      throw new Error('Saved workspace is no longer a real directory.');
    }
    root = realpathSync(savedSettings.workspacePath);
  } catch (cause) {
    workspaceWarning = publicErrorMessage(cause, 'Saved workspace could not be restored.');
    root = launchRoot;
    auth.updateSettings({ ...savedSettings, workspacePath: root });
  }
  const runs = new Map();

  const trimRunHistory = () => {
    if (runs.size <= 20) return;
    for (const [id, run] of runs) {
      if (runs.size <= 20) break;
      if (!ACTIVE_RUN_STATUSES.has(run.status)) runs.delete(id);
    }
  };

  const executeRun = async (run) => {
    run.status = 'running';
    run.startedAt = new Date().toISOString();
    try {
      const result = await runExecutionEngine({
        projectRoot: run.projectRoot,
        profile: run.profile,
        steps: run.steps,
        timeoutMs: run.timeoutMs,
        retries: run.retries,
        concurrency: run.concurrency,
        runHooks: run.runHooks !== false,
        approval: run.approval,
        signal: run.controller.signal,
        traceId: run.id,
        source: run.source || 'control-center',
        onEvent: (event) => {
          if (event.type === 'verification.hooks.phase.started') {
            run.hookStages = { ...(run.hookStages || {}), [event.phase]: 'running' };
            return;
          }
          if (event.type === 'verification.hooks.phase.completed') {
            run.hookStages = { ...(run.hookStages || {}), [event.phase]: event.outcome };
            return;
          }
          const check = run.checks.find((item) => item.name === event.name);
          if (!check) return;
          if (event.type === 'verification.check.started') {
            check.status = 'running';
            run.activeChecks = [...new Set([...(run.activeChecks || []), event.name])];
            run.activeCheck = run.activeChecks.join(', ');
          } else if (event.type === 'verification.check.retrying') {
            check.status = 'running';
            check.retryCount = event.attempt;
          } else if (event.type === 'verification.check.completed'
            || event.type === 'verification.check.cancelled'
            || event.type === 'verification.check.skipped') {
            check.status = event.status || (event.type.endsWith('.skipped') ? 'skipped' : 'cancelled');
            check.durationMs = event.durationMs || 0;
            check.attempts = event.attempts || check.attempts || 0;
            check.retryCount = event.retryCount || check.retryCount || 0;
            check.exitCode = event.exitCode ?? null;
            check.errorCode = event.errorCode || null;
            run.activeChecks = (run.activeChecks || []).filter((name) => name !== event.name);
            run.activeCheck = run.activeChecks.length ? run.activeChecks.join(', ') : null;
          }
        },
      });
      run.traceId = result.traceId;
      run.checks = result.checks;
      run.status = result.status;
      run.evaluation = result.evaluation;
      run.evidenceSaved = result.evidenceSaved;
      if (result.traceWarning) run.traceWarning = result.traceWarning;
      if (result.evidenceWarning) run.evidenceWarning = result.evidenceWarning;
      if (result.error) run.error = result.error;
    } catch (cause) {
      run.status = run.controller.signal.aborted ? 'cancelled' : 'error';
      run.error = publicErrorMessage(cause, 'Verification run failed.');
    } finally {
      run.activeCheck = null;
      run.activeChecks = [];
      run.completedAt = new Date().toISOString();
    }
  };

  const queueExecution = ({ profile, steps, timeoutMs, retries = 0, concurrency = 1, hooks = { preVerification: [], postVerification: [], total: 0, requireApproval: false }, approval = null, runHooks = true, kind = 'verification', scriptName = null, source = 'control-center' }) => {
    const active = [...runs.values()].find((run) => ACTIVE_RUN_STATUSES.has(run.status));
    if (active) throw requestError(409, 'An execution is already active (' + active.id + ').');
    const id = randomUUID();
    const run = {
      id,
      projectRoot: root,
      status: 'queued',
      profile,
      timeoutMs,
      retries,
      concurrency,
      hooks,
      approval,
      runHooks,
      steps,
      kind,
      scriptName,
      source,
      controller: new globalThis.AbortController(),
      checks: [
        ...(runHooks ? hooks.preVerification : []),
        ...steps,
        ...(runHooks ? hooks.postVerification : []),
      ].map((step) => ({
        name: step.name, status: 'queued', durationMs: 0, attempts: 0, retryCount: 0,
      })),
      activeCheck: null,
      activeChecks: [],
      startedAt: null,
      completedAt: null,
      evidenceSaved: false,
      traceId: id,
      evaluation: null,
    };
    runs.set(id, run);
    trimRunHistory();
    Promise.resolve().then(() => { void executeRun(run); });
    return run;
  };

  return createServer(async (request, response) => {
    const method = request.method || 'GET';
    try {
    if (!['GET', 'HEAD', 'POST', 'PUT', 'DELETE'].includes(method)) {
      response.setHeader('Allow', 'GET, HEAD, POST, PUT, DELETE');
      send(response, method, 405, 'text/plain; charset=utf-8', 'Method not allowed');
      return;
    }
    const expectedHost = '127.0.0.1:' + request.socket.localPort;
    const expectedOrigin = 'http://' + expectedHost;
    if (String(request.headers.host || '').toLowerCase() !== expectedHost) {
      send(response, method, 421, 'text/plain; charset=utf-8', 'Use the local FORGE address printed in the terminal.');
      return;
    }
    const requestPath = (request.url || '/').split('?', 1)[0];
    const isApiMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
      && requestPath.startsWith('/api/');
    if (isApiMutation && request.headers.origin !== expectedOrigin) {
      send(response, method, 403, 'application/json; charset=utf-8', JSON.stringify({
        error: 'A same-origin browser request is required for local FORGE actions.',
      }));
      return;
    }
    if (request.headers.origin) {
      try {
        const origin = new URL(request.headers.origin);
        if (origin.origin !== expectedOrigin) {
          send(response, method, 403, 'text/plain; charset=utf-8', 'Cross-origin requests are not allowed.');
          return;
        }
      } catch {
        send(response, method, 403, 'text/plain; charset=utf-8', 'Invalid request origin.');
        return;
      }
    }
    if (isApiMutation && request.headers['sec-fetch-site']
      && request.headers['sec-fetch-site'] !== 'same-origin') {
      send(response, method, 403, 'application/json; charset=utf-8', JSON.stringify({
        error: 'Cross-site verification requests are not allowed.',
      }));
      return;
    }
    let requestUrl;
    try {
      requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
    } catch {
      send(response, method, 400, 'text/plain; charset=utf-8', 'Invalid request path.');
      return;
    }
    const pathname = requestUrl.pathname;
    if (pathname === '/api/auth/status' && (method === 'GET' || method === 'HEAD')) {
      const user = auth.getUser(request.headers.cookie);
      send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
        configured: auth.isConfigured(),
        setupRequired: !auth.isConfigured(),
        authenticated: Boolean(user),
        user,
        workspacePath: root,
        workspaceWarning,
      }));
      return;
    }
    if (pathname === '/api/auth/setup' && method === 'POST') {
      try {
        const body = await readJsonRequest(request);
        if (body.settings && typeof body.settings.workspacePath === 'string') {
          const selectedPath = path.resolve(body.settings.workspacePath);
          const selectedInfo = lstatSync(selectedPath);
          if (selectedInfo.isSymbolicLink() || !selectedInfo.isDirectory()) {
            throw requestError(400, 'Workspace path must be an existing real directory, not a symbolic link.');
          }
          body.settings.workspacePath = realpathSync(selectedPath);
        }
        const user = auth.setup(body);
        root = auth.getSettings().workspacePath;
        const session = auth.login({
          username: body.username,
          password: body.password,
          remoteAddress: request.socket.remoteAddress || 'local',
        });
        response.setHeader('Set-Cookie', session.cookie);
        send(response, method, 201, 'application/json; charset=utf-8', JSON.stringify({
          user, settings: auth.getSettings(),
        }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      try {
        const body = await readJsonRequest(request);
        const session = auth.login({
          username: body.username,
          password: body.password,
          remoteAddress: request.socket.remoteAddress || 'local',
        });
        response.setHeader('Set-Cookie', session.cookie);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          user: session.user, settings: auth.getSettings(),
        }));
      } catch (cause) {
        request.resume();
        send(response, method, 401, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/auth/logout' && method === 'POST') {
      response.setHeader('Set-Cookie', auth.logout(request.headers.cookie));
      send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ loggedOut: true }));
      return;
    }

    const session = auth.getUser(request.headers.cookie);
    if (pathname.startsWith('/api/') && !session
      && !(pathname === '/api/workspace/browse' && !auth.isConfigured())) {
      send(response, method, 401, 'application/json; charset=utf-8', JSON.stringify({
        error: 'Sign in to the local FORGE Control Center to continue.',
        authenticationRequired: true,
      }));
      return;
    }
    if (session) {
      const refreshed = auth.refreshCookie(request.headers.cookie);
      if (refreshed) response.setHeader('Set-Cookie', refreshed);
    }
    if (pathname === '/api/roadmap' && (method === 'GET' || method === 'HEAD')) {
      try {
        const domainValue = requestUrl.searchParams.get('domain');
        const limitValue = requestUrl.searchParams.get('limit');
        const roadmap = readProductRoadmap({
          query: requestUrl.searchParams.get('q') || '',
          status: requestUrl.searchParams.get('status') || 'all',
          domain: domainValue === null ? null : (/^[0-9]+$/.test(domainValue) ? Number(domainValue) : NaN),
          limit: limitValue === null ? 1000 : (/^[0-9]+$/.test(limitValue) ? Number(limitValue) : NaN),
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(roadmap));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause, 'Unable to read the canonical roadmap.'),
        }));
      }
      return;
    }
    if (pathname === '/api/workspace/browse' && (method === 'GET' || method === 'HEAD')) {
      try {
        const requestedPath = requestUrl.searchParams.get('path') || auth.getSettings().workspacePath;
        if (!requestedPath || requestedPath.length > 4096) {
          throw requestError(400, 'Choose a valid absolute directory path.');
        }
        const selected = path.resolve(requestedPath);
        const selectedInfo = lstatSync(selected);
        if (selectedInfo.isSymbolicLink() || !selectedInfo.isDirectory()) {
          throw requestError(400, 'The selected path must be an existing directory, not a symbolic link.');
        }
        const canonical = realpathSync(selected);
        let allowedRoots = [];
        const isWithin = (base, candidate) => {
          const relative = path.relative(base, candidate);
          return relative === '' || (relative !== '..'
            && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
        };
        if (!session) {
          if (auth.isConfigured()) throw requestError(401, 'Sign in to browse workspace folders.');
          allowedRoots = [...new Set([realpathSync(os.homedir()), realpathSync(root)])];
          if (!allowedRoots.some((base) => isWithin(base, canonical))) {
            throw requestError(403, 'First-time setup can browse your home directory and the workspace FORGE was launched against.');
          }
        }
        const directories = readdirSync(canonical, { withFileTypes: true })
          .filter((entry) => entry.isDirectory()
            && (!entry.name.startsWith('.') || ['.github', '.vscode'].includes(entry.name))
            && !['.git', '.cache', 'node_modules'].includes(entry.name))
          .map((entry) => {
            const child = path.join(canonical, entry.name);
            try {
              const info = lstatSync(child);
              if (info.isSymbolicLink() || !info.isDirectory()) return null;
              return { name: entry.name, path: child };
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))
          .slice(0, 150);
        const parentCandidate = path.dirname(canonical);
        const parent = parentCandidate === canonical ? null
          : !session && !allowedRoots.some((base) => isWithin(base, parentCandidate))
            ? null : parentCandidate;
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          path: canonical,
          parent,
          directories,
        }));
      } catch (cause) {
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/auth/me' && (method === 'GET' || method === 'HEAD')) {
      send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
        user: session, settings: auth.getSettings(),
      }));
      return;
    }
    if (pathname === '/api/resource-budget' && (method === 'GET' || method === 'HEAD')) {
      try {
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          resourceBudget: getProjectResourceBudget(root),
        }));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/resource-budget' && method === 'PUT') {
      try {
        const body = await readJsonRequest(request);
        const resourceBudget = updateProjectResourceBudget(root, body);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ resourceBudget }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/environment-policy' && (method === 'GET' || method === 'HEAD')) {
      try {
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          allowlist: getProjectEnvironmentAllowlist(root),
          baseline: DEFAULT_VERIFICATION_ENVIRONMENT,
        }));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/environment-policy' && method === 'PUT') {
      try {
        const body = await readJsonRequest(request, 8192);
        if (Object.keys(body).some((key) => key !== 'allowlist')) {
          throw requestError(400, 'Only the environment variable allowlist may be changed here.');
        }
        const allowlist = updateProjectEnvironmentAllowlist(root, body.allowlist);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          allowlist,
          baseline: DEFAULT_VERIFICATION_ENVIRONMENT,
        }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/update/status' && (method === 'GET' || method === 'HEAD')) {
      try {
        const status = await readUpdateStatus({ packageRoot: PACKAGE_ROOT, fetchImplementation });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(status));
      } catch (cause) {
        send(response, method, 503, 'application/json; charset=utf-8', JSON.stringify({
          error: cause instanceof Error ? cause.message : 'Unable to check FORGE updates.',
        }));
      }
      return;
    }
    if (pathname === '/api/update/apply' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 1024);
        if (Object.keys(body).some((key) => key !== 'confirmed') || body.confirmed !== true) {
          throw requestError(400, 'Explicit update confirmation is required.');
        }
        const status = await readUpdateStatus({ packageRoot: PACKAGE_ROOT, fetchImplementation });
        if (!status.updateAvailable) throw requestError(409, 'No supported FORGE update is currently available.');
        const result = await executeUpdate({ status });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ result, status }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: cause instanceof Error ? cause.message : String(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/settings' && (method === 'GET' || method === 'HEAD')) {
      send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
        settings: { ...auth.getSettings(), workspacePath: root },
      }));
      return;
    }
    if (pathname === '/api/settings' && method === 'PUT') {
      try {
        const body = await readJsonRequest(request);
        const allowed = new Set(['theme', 'morningStart', 'afternoonStart', 'eveningStart', 'sessionTimeoutMinutes', 'workspacePath']);
        const unexpected = Object.keys(body).filter((key) => !allowed.has(key));
        if (unexpected.length) throw requestError(400, 'Unsupported setting(s): ' + unexpected.join(', '));
        const current = auth.getSettings();
        const nextPath = body.workspacePath === undefined ? root : String(body.workspacePath);
        const pathInfo = lstatSync(nextPath);
        if (pathInfo.isSymbolicLink() || !pathInfo.isDirectory()) {
          throw requestError(400, 'Workspace path must be an existing real directory, not a symbolic link.');
        }
        const canonicalPath = realpathSync(nextPath);
        const settings = auth.updateSettings({
          ...current,
          ...body,
          workspacePath: canonicalPath,
        });
        root = canonicalPath;
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          settings: { ...settings, workspacePath: root },
        }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/auth/profile' && method === 'PUT') {
      try {
        const body = await readJsonRequest(request);
        if (Object.keys(body).some((key) => key !== 'displayName')) {
          throw requestError(400, 'Only the display name can be changed through this endpoint.');
        }
        const user = auth.updateProfile({ session, displayName: body.displayName });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ user }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/auth/password' && method === 'POST') {
      try {
        const body = await readJsonRequest(request);
        auth.changePassword({ session, ...body });
        response.setHeader('Set-Cookie', auth.logout(request.headers.cookie));
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          passwordChanged: true, signInRequired: true,
        }));
      } catch (cause) {
        request.resume();
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/policy/rules' && method === 'POST') {
      try {
        const body = await readJsonRequest(request);
        if (!['allow', 'deny'].includes(body.effect)) throw requestError(400, 'Effect must be allow or deny.');
        if (!['add', 'remove'].includes(body.operation)) throw requestError(400, 'Operation must be add or remove.');
        if (!isToolPattern(body.pattern)) throw requestError(400, 'Rule must be a valid tool name or wildcard pattern.');
        const policyFile = path.join(root, '.forge', 'policy.json');
        let policy = createDefaultPolicy();
        try {
          policy = normalizePolicy(JSON.parse(readBoundedFile(policyFile, 64 * 1024)));
        } catch (cause) {
          if (cause?.code !== 'ENOENT') throw cause;
        }
        const rules = new Set(policy[body.effect]);
        if (body.operation === 'add') rules.add(body.pattern);
        else rules.delete(body.pattern);
        const otherEffect = body.effect === 'allow' ? 'deny' : 'allow';
        policy = normalizePolicy({
          ...policy,
          [body.effect]: [...rules],
          [otherEffect]: policy[otherEffect],
        });
        writeLocalJson(root, path.join('.forge', 'policy.json'), policy);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          policy: {
            default: policy.default,
            allow: policy.allow,
            deny: policy.deny,
          },
        }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/cli/actions' && (method === 'GET' || method === 'HEAD')) {
      send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
        actions: GUI_CLI_ACTIONS,
        arbitraryShell: false,
      }));
      return;
    }
    if (pathname === '/api/cli/execute' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 12 * 1024);
        const allowed = new Set(['action', 'profile', 'timeoutSeconds', 'concurrency', 'tool', 'confirmed']);
        const unexpected = Object.keys(body).filter((key) => !allowed.has(key));
        if (unexpected.length) throw requestError(400, 'Unsupported CLI runner option(s): ' + unexpected.join(', '));
        if (typeof body.action !== 'string' || !GUI_CLI_ACTIONS.some((item) => item.id === body.action)) {
          throw requestError(400, 'Choose a supported FORGE CLI operation.');
        }
        const profile = body.profile === undefined ? 'standard' : body.profile;
        if (!['quick', 'standard', 'release'].includes(profile)) {
          throw requestError(400, 'Profile must be quick, standard or release.');
        }
        const timeoutSeconds = body.timeoutSeconds === undefined ? 120 : body.timeoutSeconds;
        if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 1800) {
          throw requestError(400, 'Timeout must be a whole number from 1 to 1800 seconds.');
        }
        const concurrency = body.concurrency === undefined ? 1 : body.concurrency;
        if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) {
          throw requestError(400, 'Concurrency must be a whole number from 1 to 8.');
        }
        if (body.action === 'engine-run' && body.confirmed !== true) {
          throw requestError(400, 'Explicit confirmation is required before executing project checks.');
        }
        if (body.action !== 'engine-run' && body.confirmed !== undefined && typeof body.confirmed !== 'boolean') {
          throw requestError(400, 'confirmed must be a boolean.');
        }
        if (body.action === 'policy-evaluate'
          && (typeof body.tool !== 'string' || !body.tool.trim() || body.tool.length > 128)) {
          throw requestError(400, 'A tool identifier of 1–128 characters is required.');
        }

        const argsByAction = {
          doctor: ['doctor', '--json'],
          inspect: ['inspect', root, '--deep', '--json'],
          backends: ['backends', root, '--profile', profile, '--json'],
          languages: ['languages', root, '--json'],
          'engine-plan': ['engine', 'plan', root, '--profile', profile, '--timeout', String(timeoutSeconds), '--concurrency', String(concurrency), '--json'],
          'engine-run': ['engine', 'run', root, '--profile', profile, '--timeout', String(timeoutSeconds), '--concurrency', String(concurrency), '--json'],
          'engine-deploy': ['engine', 'deploy', root, '--dry-run', '--json'],
          'trace-list': ['trace', 'list', '--format', 'json', '--limit', '50'],
          'policy-show': ['guard', 'policy', 'show', '--json'],
          'policy-evaluate': ['guard', 'check', '--tool', body.tool, '--json'],
        };
        const stdout = createCliOutputCapture();
        const stderr = createCliOutputCapture(256 * 1024);
        const { main: runForgeCli } = await import('./cli.js');
        const exitCode = await runForgeCli(argsByAction[body.action], {
          cwd: root,
          stdout,
          stderr,
        });
        const out = stdout.read();
        const err = stderr.read();
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          action: body.action,
          exitCode,
          status: exitCode === 0 ? 'passed' : 'failed',
          stdout: out.output,
          stderr: err.output,
          outputTruncated: out.truncated || err.truncated,
          executed: true,
          shellUsed: false,
        }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/assistant/recommendations' && (method === 'GET' || method === 'HEAD')) {
      try {
        const result = createTaskRecommendations(root);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(result));
      } catch (cause) {
        send(response, method, 500, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause, 'Unable to build local recommendations.'),
        }));
      }
      return;
    }
    if (pathname === '/api/tasks' && (method === 'GET' || method === 'HEAD')) {
      const manifest = readPackage(root);
      const scripts = manifest.scripts && typeof manifest.scripts === 'object' && !Array.isArray(manifest.scripts)
        ? Object.entries(manifest.scripts)
          .filter(([name, command]) => /^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/.test(name)
            && typeof command === 'string' && command.trim().length > 0)
          .map(([name, command]) => ({ name, command, requiresConfirmation: true }))
        : [];
      const declared = typeof manifest.packageManager === 'string' ? manifest.packageManager.split('@')[0] : '';
      const manager = ['npm', 'pnpm', 'yarn', 'bun'].includes(declared) ? declared
        : existsSync(path.join(root, 'pnpm-lock.yaml')) ? 'pnpm'
          : existsSync(path.join(root, 'yarn.lock')) ? 'yarn'
            : existsSync(path.join(root, 'bun.lock')) || existsSync(path.join(root, 'bun.lockb')) ? 'bun' : 'npm';
      send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
        packageManager: manager,
        scripts,
        project: root,
      }));
      return;
    }
    if (pathname === '/api/tasks/run' && method === 'POST') {
      try {
        const body = await readJsonRequest(request);
        if (body.confirmed !== true) throw requestError(400, 'Explicit confirmation is required before running a project script.');
        if (typeof body.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/.test(body.name)) {
          throw requestError(400, 'A valid package script name is required.');
        }
        const manifest = readPackage(root);
        const scripts = manifest.scripts && typeof manifest.scripts === 'object' ? manifest.scripts : {};
        if (typeof scripts[body.name] !== 'string' || !scripts[body.name].trim()) {
          throw requestError(404, 'That script is not declared in this project package.json.');
        }
        const timeoutSeconds = body.timeoutSeconds === undefined ? 600 : body.timeoutSeconds;
        const retries = body.retries === undefined ? 0 : body.retries;
        if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 1800
          || !Number.isSafeInteger(retries) || retries < 0 || retries > 3) {
          throw requestError(400, 'Timeout must be 1–1800 seconds and retries must be 0–3.');
        }
        const declared = typeof manifest.packageManager === 'string' ? manifest.packageManager.split('@')[0] : '';
        const manager = ['npm', 'pnpm', 'yarn', 'bun'].includes(declared) ? declared
          : existsSync(path.join(root, 'pnpm-lock.yaml')) ? 'pnpm'
            : existsSync(path.join(root, 'yarn.lock')) ? 'yarn'
              : existsSync(path.join(root, 'bun.lock')) || existsSync(path.join(root, 'bun.lockb')) ? 'bun' : 'npm';
        const step = {
          adapter: 'node',
          name: 'script:' + body.name,
          command: process.platform === 'win32' ? manager + '.cmd' : manager,
          args: ['run', body.name],
          shell: process.platform === 'win32',
          timeoutMs: timeoutSeconds * 1000,
          retryBudget: retries,
        };
        const run = queueExecution({
          profile: 'script:' + body.name,
          steps: [step],
          timeoutMs: timeoutSeconds * 1000,
          retries,
          kind: 'script',
          scriptName: body.name,
          runHooks: false,
          source: 'gui-task',
        });
        send(response, method, 202, 'application/json; charset=utf-8', JSON.stringify({ run: publicRun(run) }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/credentials/list' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 12 * 1024);
        const credentials = auth.listCredentials({ session, currentPassword: body.currentPassword });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          credentials,
          encryptedAtRest: true,
        }));
      } catch (cause) {
        request.resume();
        send(response, method, cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400,
          'application/json; charset=utf-8', JSON.stringify({
            error: publicErrorMessage(cause),
          }));
      }
      return;
    }
    if (pathname === '/api/credentials' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 12 * 1024);
        const credential = auth.saveCredential({
          session,
          currentPassword: body.currentPassword,
          id: body.id,
          label: body.label,
          username: body.username,
          secret: body.secret,
          notes: body.notes,
        });
        send(response, method, 201, 'application/json; charset=utf-8', JSON.stringify({
          credential,
          encryptedAtRest: true,
        }));
      } catch (cause) {
        request.resume();
        send(response, method, cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400,
          'application/json; charset=utf-8', JSON.stringify({
            error: publicErrorMessage(cause),
          }));
      }
      return;
    }
    if (pathname === '/api/credentials/reveal' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 12 * 1024);
        const credential = auth.revealCredential({
          session,
          currentPassword: body.currentPassword,
          id: body.id,
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ credential }));
      } catch (cause) {
        request.resume();
        send(response, method, cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400,
          'application/json; charset=utf-8', JSON.stringify({
            error: publicErrorMessage(cause),
          }));
      }
      return;
    }
    if (pathname === '/api/credentials/delete' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 12 * 1024);
        const result = auth.deleteCredential({
          session,
          currentPassword: body.currentPassword,
          id: body.id,
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(result));
      } catch (cause) {
        request.resume();
        send(response, method, cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400,
          'application/json; charset=utf-8', JSON.stringify({
            error: publicErrorMessage(cause),
          }));
      }
      return;
    }
    if (pathname === '/api/files' && (method === 'GET' || method === 'HEAD')) {
      try {
        const listing = workspaceDirectoryListing(root, requestUrl.searchParams.get('path') || '');
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(listing));
      } catch (cause) {
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/files/read' && (method === 'GET' || method === 'HEAD')) {
      try {
        const selectedPath = requestUrl.searchParams.get('path') || '';
        const file = readWorkspaceTextFile(root, selectedPath);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(file));
      } catch (cause) {
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/files/preview' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 1200 * 1024);
        if (typeof body.path !== 'string' || typeof body.content !== 'string') {
          throw requestError(400, 'A workspace-relative file path and text content are required.');
        }
        const current = readWorkspaceTextFile(root, body.path);
        if (current.sha256 !== String(body.expectedSha256 || '').toLowerCase()) {
          throw requestError(409, 'This file changed after it was opened. Re-open it before previewing your edit.');
        }
        if (body.content.includes(String.fromCharCode(0))) {
          throw requestError(415, 'NUL bytes are not accepted in editable text files.');
        }
        if (Buffer.byteLength(body.content, 'utf8') > WORKSPACE_MAX_EDIT_BYTES) {
          throw requestError(413, 'Edited text must not exceed 512 KiB.');
        }
        const diff = createTextDiff(current.content, body.content, current.path);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          path: current.path,
          originalSha256: current.sha256,
          proposedSha256: createHash('sha256').update(body.content, 'utf8').digest('hex'),
          ...diff,
        }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/files/save' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 1200 * 1024);
        if (body.confirmed !== true) throw requestError(400, 'Explicit save confirmation is required.');
        if (typeof body.path !== 'string' || typeof body.content !== 'string') {
          throw requestError(400, 'A workspace-relative file path and text content are required.');
        }
        const saved = saveWorkspaceTextFile(root, body.path, body.content, body.expectedSha256);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          saved: true,
          file: saved,
        }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/ai/status' && (method === 'GET' || method === 'HEAD')) {
      try {
        const result = await getLocalAiStatus(fetchImplementation);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(result));
      } catch (cause) {
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          provider: 'ollama',
          endpoint: 'http://127.0.0.1:11434',
          status: 'offline',
          models: [],
          detail: publicErrorMessage(cause, 'Local Ollama could not be reached.'),
        }));
      }
      return;
    }
    if (pathname === '/api/ai/explain' && method === 'POST') {
      try {
        const body = await readJsonRequest(request);
        if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 8000) {
          throw requestError(400, 'Prompt must be between 1 and 8000 characters.');
        }
        const model = typeof body.model === 'string' && /^(?!https?:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(body.model)
          ? body.model : '';
        if (!model) throw requestError(400, 'Select a model reported by the local Ollama service.');
        const inference = await runLocalInference({
          fetchImplementation,
          model,
          prompt: body.prompt,
          timeoutMs: 60_000,
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          response: inference.response,
          model,
          provider: 'ollama',
          localOnly: true,
          metrics: inference.metrics,
        }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 502;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause, 'Local AI request failed.'),
        }));
      }
      return;
    }
    if (pathname === '/api/ai/infer' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 48 * 1024);
        const allowed = new Set(['model', 'prompt', 'system', 'temperature', 'topP', 'maxTokens', 'timeoutMs']);
        const unexpected = Object.keys(body).filter((key) => !allowed.has(key));
        if (unexpected.length) throw requestError(400, 'Unsupported inference option(s): ' + unexpected.join(', '));
        if (typeof body.model !== 'string' || !/^(?!https?:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(body.model)) {
          throw requestError(400, 'Select a valid local model name.');
        }
        const status = await getLocalAiStatus(fetchImplementation);
        if (status.status !== 'online' || !status.models.some((item) => item.name === body.model)) {
          throw requestError(409, 'The selected model is not currently available from local Ollama.');
        }
        const inference = await runLocalInference({ fetchImplementation, ...body });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ inference }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode
          : cause instanceof TypeError || cause instanceof RangeError ? 400 : 502;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause, 'Local inference failed.'),
        }));
      }
      return;
    }
    if (pathname === '/api/ai/evaluate' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 64 * 1024);
        const allowed = new Set(['model', 'cases', 'minimumScore', 'concurrency', 'timeoutMs']);
        const unexpected = Object.keys(body).filter((key) => !allowed.has(key));
        if (unexpected.length) throw requestError(400, 'Unsupported evaluation option(s): ' + unexpected.join(', '));
        if (typeof body.model !== 'string' || !/^(?!https?:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(body.model)) {
          throw requestError(400, 'Select a valid local model name.');
        }
        const status = await getLocalAiStatus(fetchImplementation);
        if (status.status !== 'online' || !status.models.some((item) => item.name === body.model)) {
          throw requestError(409, 'The selected model is not currently available from local Ollama.');
        }
        const evaluation = await evaluateLocalModel({ fetchImplementation, ...body });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(evaluation));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode
          : cause instanceof TypeError || cause instanceof RangeError ? 400 : 502;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause, 'Local model evaluation failed.'),
        }));
      }
      return;
    }
    if (pathname === '/api/ai/plan-draft' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 12 * 1024);
        const allowed = new Set(['model', 'goal', 'profile']);
        const unexpected = Object.keys(body).filter((key) => !allowed.has(key));
        if (unexpected.length) throw requestError(400, 'Unsupported AI planning option(s): ' + unexpected.join(', '));
        if (typeof body.goal !== 'string' || !body.goal.trim() || body.goal.length > 4000) {
          throw requestError(400, 'Planning goal must contain 1–4000 characters.');
        }
        if (typeof body.model !== 'string' || !/^(?!https?:\/\/)[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(body.model)) {
          throw requestError(400, 'Select a valid model reported by local Ollama.');
        }
        const profile = body.profile === undefined ? 'standard' : body.profile;
        if (!['quick', 'standard', 'release'].includes(profile)) {
          throw requestError(400, 'Profile must be quick, standard or release.');
        }
        const status = await getLocalAiStatus(fetchImplementation);
        if (status.status !== 'online' || !status.models.some((item) => item.name === body.model)) {
          throw requestError(409, 'The selected model is not currently available from local Ollama.');
        }
        const plan = inferExecutionPlan(root, { profile });
        const draft = await draftLocalExecutionPlan({
          fetchImplementation, model: body.model, goal: body.goal, profile, checks: plan.checks,
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ draft }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 502;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause, 'Local plan drafting failed.'),
        }));
      }
      return;
    }
    if (pathname === '/api/policy/evaluate' && (method === 'GET' || method === 'HEAD')) {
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
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/overview' && (method === 'GET' || method === 'HEAD')) {
      try {
        const overview = getGuiOverview(root);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(overview));
      } catch (cause) {
        logInternalError('overview_failed', cause);
        send(response, method, 500, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/plan' && (method === 'GET' || method === 'HEAD')) {
      try {
        const timeoutText = requestUrl.searchParams.get('timeout') || '120';
        const retriesText = requestUrl.searchParams.get('retries') || '0';
        const concurrencyText = requestUrl.searchParams.get('concurrency') || '1';
        if (!/^[0-9]+$/.test(timeoutText) || !/^[0-9]+$/.test(retriesText) || !/^[0-9]+$/.test(concurrencyText)) {
          throw new Error('timeout, retries and concurrency must be whole numbers');
        }
        const result = createGuiPlan(root, {
          profile: requestUrl.searchParams.get('profile') || 'standard',
          timeoutSeconds: Number(timeoutText),
          retries: Number(retriesText),
          concurrency: Number(concurrencyText),
          only: requestUrl.searchParams.has('only') ? requestUrl.searchParams.get('only') : null,
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(result.plan));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/profiles' && (method === 'GET' || method === 'HEAD')) {
      try {
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          profiles: listExecutionProfiles(root),
          maximumProfiles: 50,
        }));
      } catch (cause) {
        send(response, method, 500, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause, 'Unable to read execution profiles.'),
        }));
      }
      return;
    }
    if (pathname === '/api/profiles' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 16 * 1024);
        const baseProfile = body.profile === undefined ? 'standard' : body.profile;
        if (!['quick', 'standard', 'release'].includes(baseProfile)) {
          throw requestError(400, 'Base profile must be quick, standard or release.');
        }
        const plan = inferExecutionPlan(root, {
          profile: baseProfile,
          timeoutSeconds: body.timeoutSeconds === undefined ? 120 : body.timeoutSeconds,
          retries: body.retries === undefined ? 0 : body.retries,
          concurrency: body.concurrency === undefined ? 1 : body.concurrency,
        });
        const saved = saveExecutionProfile(root, body, {
          availableChecks: plan.checks.map((check) => check.name),
        });
        send(response, method, 201, 'application/json; charset=utf-8', JSON.stringify({ profile: saved }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    const deleteProfileMatch = pathname.match(/^\/api\/profiles\/([A-Za-z0-9][A-Za-z0-9._-]{0,47})$/);
    if (deleteProfileMatch && method === 'DELETE') {
      try {
        const result = deleteExecutionProfile(root, deleteProfileMatch[1]);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(result));
      } catch (cause) {
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 404;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/export/plan' && (method === 'GET' || method === 'HEAD')) {
      try {
        const timeoutText = requestUrl.searchParams.get('timeout') || '120';
        const retriesText = requestUrl.searchParams.get('retries') || '0';
        const concurrencyText = requestUrl.searchParams.get('concurrency') || '1';
        if (!/^[0-9]+$/.test(timeoutText) || !/^[0-9]+$/.test(retriesText) || !/^[0-9]+$/.test(concurrencyText)) {
          throw new Error('timeout, retries and concurrency must be whole numbers');
        }
        const plan = inferExecutionPlan(root, {
          profile: requestUrl.searchParams.get('profile') || 'standard',
          timeoutSeconds: Number(timeoutText),
          retries: Number(retriesText),
          concurrency: Number(concurrencyText),
          only: requestUrl.searchParams.has('only') ? requestUrl.searchParams.get('only') : null,
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          filename: 'forge-execution-plan.json',
          contentType: 'application/json',
          content: serializeExecutionPlan(plan),
        }));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    const exportTraceId = pathname.startsWith('/api/export/traces/')
      ? pathname.slice('/api/export/traces/'.length) : '';
    if (/^[0-9a-f-]{36}$/i.test(exportTraceId) && (method === 'GET' || method === 'HEAD')) {
      try {
        const format = requestUrl.searchParams.get('format') || 'json';
        if (!['json', 'csv', 'junit'].includes(format)) throw requestError(400, 'format must be json, csv or junit.');
        const trace = readExecutionTrace(root, exportTraceId);
        const extension = format === 'junit' ? 'xml' : format;
        const contentType = format === 'json' ? 'application/json' : format === 'csv' ? 'text/csv' : 'application/xml';
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          filename: 'forge-execution-' + exportTraceId + '.' + extension,
          contentType,
          content: serializeExecutionTrace(trace, format),
        }));
      } catch (cause) {
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 404;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/engine/plan' && (method === 'GET' || method === 'HEAD')) {
      try {
        const timeoutText = requestUrl.searchParams.get('timeout') || '120';
        const retriesText = requestUrl.searchParams.get('retries') || '0';
        const concurrencyText = requestUrl.searchParams.get('concurrency') || '1';
        if (!/^[0-9]+$/.test(timeoutText) || !/^[0-9]+$/.test(retriesText) || !/^[0-9]+$/.test(concurrencyText)) {
          throw new Error('timeout, retries and concurrency must be whole numbers');
        }
        const plan = inferExecutionPlan(root, {
          profile: requestUrl.searchParams.get('profile') || 'standard',
          timeoutSeconds: Number(timeoutText),
          retries: Number(retriesText),
          concurrency: Number(concurrencyText),
          only: requestUrl.searchParams.has('only') ? requestUrl.searchParams.get('only') : null,
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(plan));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/traces' && (method === 'GET' || method === 'HEAD')) {
      try {
        const limitText = requestUrl.searchParams.get('limit') || '20';
        if (!/^[0-9]+$/.test(limitText)) throw new Error('trace limit must be a whole number');
        const traces = listExecutionTraces(root, Number(limitText));
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ traces }));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/traces/compare' && (method === 'GET' || method === 'HEAD')) {
      try {
        const baseline = requestUrl.searchParams.get('baseline') || '';
        const candidate = requestUrl.searchParams.get('candidate') || '';
        if (!baseline || !candidate) throw requestError(400, 'Both baseline and candidate trace IDs are required.');
        const readThreshold = (name, fallback, maximum) => {
          const value = requestUrl.searchParams.get(name);
          if (value === null) return fallback;
          if (!/^[0-9]+$/.test(value) || Number(value) > maximum) {
            throw requestError(400, name + ' must be a whole number from 0 to ' + maximum + '.');
          }
          return Number(value);
        };
        const comparison = compareExecutionTraces(root, baseline, candidate, {
          maxRegressions: readThreshold('maxRegressions', 0, 1000),
          maxScoreDrop: readThreshold('maxScoreDrop', 0, 100),
          maxRuntimeIncreasePercent: readThreshold('maxRuntimeIncreasePercent', 100, 10000),
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ comparison }));
      } catch (cause) {
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    const traceId = pathname.startsWith('/api/traces/') ? pathname.slice('/api/traces/'.length) : '';
    if (/^[0-9a-f-]{36}$/i.test(traceId) && (method === 'GET' || method === 'HEAD')) {
      try {
        const trace = readExecutionTrace(root, traceId);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ trace }));
      } catch (cause) {
        send(response, method, 404, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/deployment/candidate-plan' && (method === 'GET' || method === 'HEAD')) {
      try {
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(createReleaseCandidatePlan(root)));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/deployment/candidates' && (method === 'GET' || method === 'HEAD')) {
      try {
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({
          candidates: listReleaseCandidates(root, 20),
        }));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/deployment/verify-candidate' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 4096);
        if (Object.keys(body).some((key) => key !== 'candidateId')) {
          throw requestError(400, 'Only candidateId is accepted.');
        }
        const result = await verifyReleaseCandidate(root, body.candidateId);
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ verification: result }));
      } catch (cause) {
        request.resume();
        send(response, method, cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400,
          'application/json; charset=utf-8', JSON.stringify({
            error: publicErrorMessage(cause),
          }));
      }
      return;
    }
    if (pathname === '/api/deployment/build' && method === 'POST') {
      try {
        const body = await readJsonRequest(request, 4096);
        const unexpected = Object.keys(body).filter((key) => !['confirmed', 'includeDebian'].includes(key));
        if (unexpected.length) throw requestError(400, 'Unsupported candidate build option(s): ' + unexpected.join(', '));
        if (body.confirmed !== true) throw requestError(400, 'Explicit release candidate build confirmation is required.');
        if (body.includeDebian !== undefined && typeof body.includeDebian !== 'boolean') {
          throw requestError(400, 'includeDebian must be a boolean.');
        }
        const candidate = await buildReleaseCandidate(root, {
          confirmed: true,
          includeDebian: body.includeDebian !== false,
        });
        send(response, method, 201, 'application/json; charset=utf-8', JSON.stringify({ candidate }));
      } catch (cause) {
        request.resume();
        send(response, method, cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400,
          'application/json; charset=utf-8', JSON.stringify({
            error: publicErrorMessage(cause, 'Release candidate verification or evaluation gates have not passed.'),
          }));
      }
      return;
    }
    if (pathname === '/api/deployment/github' && (method === 'GET' || method === 'HEAD')) {
      try {
        const remote = spawnSync('git', ['config', '--get', 'remote.origin.url'], {
          cwd: root, encoding: 'utf8', stdio: 'pipe', timeout: 5000, maxBuffer: 4096,
        });
        const result = await fetchGitHubDeploymentStatuses({
          remote: remote.status === 0 ? remote.stdout.trim() : null,
          fetchImplementation,
        });
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(result));
      } catch (cause) {
        send(response, method, 502, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause, 'Unable to read GitHub deployment status.'),
        }));
      }
      return;
    }
    if (pathname === '/api/deployment/plan' && (method === 'GET' || method === 'HEAD')) {
      try {
        send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify(createDeploymentPlan(root)));
      } catch (cause) {
        send(response, method, 400, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    if (pathname === '/api/verification-runs' && (method === 'GET' || method === 'HEAD')) {
      const latest = [...runs.values()]
        .sort((left, right) => String(right.startedAt || '').localeCompare(String(left.startedAt || '')))
        .slice(0, 10)
        .map(publicRun);
      send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ runs: latest }));
      return;
    }
    if (pathname === '/api/verification-runs' && method === 'POST') {
      try {
        const body = await readJsonRequest(request);
        const allowed = new Set(['profile', 'timeoutSeconds', 'retries', 'concurrency', 'only', 'profileName', 'approvalGranted', 'approvalMethod']);
        const unexpected = Object.keys(body).filter((key) => !allowed.has(key));
        if (unexpected.length) throw requestError(400, 'Unsupported verification option(s): ' + unexpected.join(', '));
        let options = body;
        let source = 'control-center';
        if (body.profileName !== undefined) {
          const profileFields = Object.keys(body).filter((key) => !['approvalGranted', 'approvalMethod'].includes(key));
          if (profileFields.length !== 1 || typeof body.profileName !== 'string'
            || (body.approvalGranted !== undefined && body.approvalGranted !== true)) {
            throw requestError(400, 'A saved profile run accepts only profileName and an explicit approval flag.');
          }
          const saved = getExecutionProfile(root, body.profileName);
          options = {
            profile: saved.profile,
            timeoutSeconds: saved.timeoutSeconds,
            retries: saved.retries,
            concurrency: saved.concurrency || 1,
            only: saved.only.join(','),
          };
          source = 'saved-profile';
        }
        const configured = createGuiPlan(root, options);
        if (body.approvalMethod !== undefined && !['control-center', 'python-sdk'].includes(body.approvalMethod)) {
          throw requestError(400, 'approvalMethod must be control-center or python-sdk.');
        }
        if (body.approvalMethod !== undefined && body.approvalGranted !== true) {
          throw requestError(400, 'approvalMethod requires approvalGranted: true.');
        }
        const approvalGranted = body.approvalGranted === true;
        if (configured.hooks.requireApproval && !approvalGranted) {
          throw requestError(403, 'This workspace requires manual approval. Review the plan and confirm before starting the run.');
        }
        const approval = approvalGranted
          ? createApprovalReceipt({
            actor: session.username,
            method: body.approvalMethod || 'control-center',
            scope: 'verification-run',
          })
          : null;
        const run = queueExecution({
          profile: body.profileName ? 'saved:' + body.profileName : configured.profile,
          steps: configured.steps,
          timeoutMs: configured.timeoutMs,
          retries: configured.retries,
          concurrency: configured.concurrency,
          hooks: configured.hooks,
          approval,
          source,
        });
        send(response, method, 202, 'application/json; charset=utf-8', JSON.stringify({ run: publicRun(run) }));
      } catch (cause) {
        request.resume();
        const statusCode = cause && Number.isInteger(cause.statusCode) ? cause.statusCode : 400;
        send(response, method, statusCode, 'application/json; charset=utf-8', JSON.stringify({
          error: publicErrorMessage(cause),
        }));
      }
      return;
    }
    const cancelMatch = pathname.match(/^\/api\/verification-runs\/([0-9a-f-]{36})\/cancel$/i);
    if (cancelMatch && method === 'POST') {
      request.resume();
      const run = runs.get(cancelMatch[1]);
      if (!run) {
        send(response, method, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'Verification run not found.' }));
        return;
      }
      if (!ACTIVE_RUN_STATUSES.has(run.status)) {
        send(response, method, 409, 'application/json; charset=utf-8', JSON.stringify({
          error: 'Verification run has already finished.',
          run: publicRun(run),
        }));
        return;
      }
      run.status = 'cancelling';
      run.controller.abort(new Error('Verification cancelled from the FORGE Control Center.'));
      send(response, method, 202, 'application/json; charset=utf-8', JSON.stringify({ run: publicRun(run) }));
      return;
    }
    const runMatch = pathname.match(/^\/api\/verification-runs\/([0-9a-f-]{36})$/i);
    if (runMatch && (method === 'GET' || method === 'HEAD')) {
      const run = runs.get(runMatch[1]);
      if (!run) {
        send(response, method, 404, 'application/json; charset=utf-8', JSON.stringify({ error: 'Verification run not found.' }));
        return;
      }
      send(response, method, 200, 'application/json; charset=utf-8', JSON.stringify({ run: publicRun(run) }));
      return;
    }
    if (method === 'POST') {
      response.setHeader('Allow', 'GET, HEAD');
      send(response, method, 405, 'text/plain; charset=utf-8', 'Method not allowed');
      return;
    }
    const file = FILES.get(pathname) || (APP_ROUTES.has(pathname) ? FILES.get('/') : null);
    if (!file) {
      send(response, method, 404, 'text/plain; charset=utf-8', 'Not found');
      return;
    }
    try {
      send(response, method, 200, file[1], readFileSync(path.join(guiRoot, file[0])));
    } catch {
      send(response, method, 500, 'text/plain; charset=utf-8', 'FORGE dashboard assets are unavailable.');
    }
    } catch (cause) {
      logRequestFailure(method, request.url, cause);
      if (!response.headersSent && !response.destroyed) {
        send(response, method, 500, 'application/json; charset=utf-8', JSON.stringify({
          error: 'The local FORGE request failed. Check the server terminal for diagnostic details.',
          requestPath: safeRequestPath(request.url),
        }));
      } else if (!response.destroyed) {
        response.destroy(cause instanceof Error ? cause : undefined);
      }
    }
  });
}

export async function startGui({ projectRoot, port = 4820, stdout = process.stdout, guiRoot } = {}) {
  const selectedPort = port === undefined || port === true ? 4820 : Number(port);
  if (!Number.isInteger(selectedPort) || selectedPort < 0 || selectedPort > 65535) {
    throw new Error('--port must be an integer from 0 to 65535');
  }
  const server = createGuiServer(projectRoot, guiRoot === undefined ? {} : { guiRoot });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(selectedPort, '127.0.0.1', resolve);
  });
  const address = server.address();
  const url = 'http://127.0.0.1:' + address.port + '/';
  stdout.write('FORGE Control Center: ' + url + '\n');
  stdout.write('Local verification controls enabled · loopback only · review project commands before running · press Ctrl+C to stop\n');
  return { server, url, port: address.port };
}
