import {
  copyFileSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendEvidence } from '../evidence.js';
import { createDeploymentPlan } from './index.js';

const COMMAND_TIMEOUT_MS = 180_000;
const MAX_COMMAND_OUTPUT = 2 * 1024 * 1024;

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    let totalBytes = 0;
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(result);
    };
    const collect = (target) => (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_COMMAND_OUTPUT) {
        child.kill('SIGTERM');
        finish(new Error('Release candidate command exceeded the 2 MiB output limit.'));
        return;
      }
      if (target === 'stdout') stdout += chunk.toString('utf8');
      else stderr += chunk.toString('utf8');
    };
    child.stdout.on('data', collect('stdout'));
    child.stderr.on('data', collect('stderr'));
    child.once('error', (cause) => finish(cause));
    child.once('close', (code, signal) => {
      if (code === 0) finish(null, { stdout, stderr, code, signal });
      else finish(new Error(
        command + ' exited with ' + (signal ? 'signal ' + signal : 'code ' + code)
        + ': ' + (stderr.trim() || stdout.trim()).slice(-4000)
      ));
    });
    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!settled) child.kill('SIGKILL');
      }, 3000).unref();
      finish(new Error(command + ' exceeded the ' + Math.round(COMMAND_TIMEOUT_MS / 1000) + ' second timeout.'));
    }, COMMAND_TIMEOUT_MS);
    timeout.unref();
  });
}

function ensureSafeOutputDirectory(projectRoot, relativePath) {
  if (path.isAbsolute(relativePath) || relativePath.split(/[\\/]+/).some((part) => part === '..')) {
    throw new Error('Release candidate output must remain inside the project workspace.');
  }
  const absolute = path.resolve(projectRoot, relativePath);
  const relative = path.relative(projectRoot, absolute);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Release candidate output path escapes the project workspace.');
  }
  let current = projectRoot;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    try {
      const info = lstatSync(current);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new Error('Release candidate output directories must be real directories, not symlinks.');
      }
    } catch (cause) {
      if (cause?.code !== 'ENOENT') throw cause;
      mkdirSync(current, { mode: 0o700 });
      const info = lstatSync(current);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new Error('Release candidate output directory changed during creation.');
      }
    }
  }
  return absolute;
}

function requireGit(root, args) {
  const command = process.platform === 'win32' ? 'git.exe' : 'git';
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code !== 0) reject(new Error('Git metadata could not be read for the release candidate.'));
      else resolve(output);
    });
  });
}

function npmInvocation(args, cwd) {
  const npmCli = process.env.npm_execpath;
  if (npmCli && path.isAbsolute(npmCli)) {
    return { command: process.execPath, args: [npmCli, ...args], cwd };
  }
  if (process.platform === 'win32') {
    const quote = (value) => '"' + String(value).replace(/"/g, '""') + '"';
    const commandLine = 'npm.cmd ' + args.map(quote).join(' ');
    return { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', commandLine], cwd };
  }
  return { command: 'npm', args, cwd };
}

export function createReleaseCandidatePlan(projectRoot) {
  const root = path.resolve(projectRoot || '');
  const deployment = createDeploymentPlan(root);
  const candidateGateIds = ['manifest', 'runtime', 'release-pipeline', 'apt-pipeline', 'verification', 'git'];
  const checks = deployment.checks.filter((check) => candidateGateIds.includes(check.id));
  return {
    schemaVersion: 1,
    mode: 'local-candidate',
    publishPerformed: false,
    signed: false,
    ready: checks.length === candidateGateIds.length && checks.every((check) => check.status === 'ready'),
    releaseVersion: deployment.releaseVersion,
    checks,
    publishGates: deployment.checks.filter((check) => ['apt-key', 'approval'].includes(check.id)),
    nextAction: checks.every((check) => check.status === 'ready')
      ? 'Build an unsigned local candidate for review; publishing still requires the protected release and APT approval gates.'
      : 'Pass the local verification and source-integrity gates before building a release candidate.',
  };
}

export function listReleaseCandidates(projectRoot, limit = 10) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    throw new RangeError('release candidate limit must be between 1 and 50');
  }
  const root = path.resolve(projectRoot || '');
  const candidates = path.join(root, 'dist', 'candidates');
  let directoryInfo;
  try { directoryInfo = lstatSync(candidates); } catch (cause) {
    if (cause?.code === 'ENOENT') return [];
    throw cause;
  }
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
    throw new Error('Release candidate storage must be a real directory, not a symlink.');
  }
  const entries = readdirSync(candidates, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .slice(0, 200);
  const results = [];
  for (const entry of entries) {
    const directory = path.join(candidates, entry.name);
    const manifestPath = path.join(directory, 'candidate.json');
    try {
      const info = lstatSync(manifestPath);
      if (info.isSymbolicLink() || !info.isFile() || info.size > 256 * 1024) continue;
      const candidate = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (candidate.schemaVersion !== 1 || candidate.mode !== 'local-candidate'
        || candidate.publishPerformed !== false || candidate.signed !== false
        || typeof candidate.candidateId !== 'string' || !Array.isArray(candidate.artifacts)
        || !candidate.artifacts.every((artifact) => (
          typeof artifact.name === 'string' && path.basename(artifact.name) === artifact.name
          && /^[a-f0-9]{64}$/i.test(artifact.sha256 || '')
          && Number.isSafeInteger(artifact.sizeBytes) && artifact.sizeBytes > 0
        ))) continue;
      results.push(candidate);
    } catch {
      // Partial or manually edited manifests are not treated as trusted candidates.
    }
  }
  return results.sort((left, right) => String(right.generatedAt).localeCompare(String(left.generatedAt)))
    .slice(0, limit);
}

export async function buildReleaseCandidate(projectRoot, { confirmed = false, includeDebian = process.platform === 'linux' } = {}) {
  if (confirmed !== true) throw new Error('Explicit candidate build confirmation is required.');
  const suppliedRoot = path.resolve(projectRoot || '');
  const rootInfo = lstatSync(suppliedRoot);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error('Release candidate workspace must be a real directory, not a symlink.');
  }
  const root = realpathSync(suppliedRoot);
  const plan = createReleaseCandidatePlan(root);
  if (!plan.ready) {
    const blocked = plan.checks.filter((check) => check.status !== 'ready')
      .map((check) => check.label + ': ' + check.detail);
    throw new Error('Release candidate build is blocked:\\n' + blocked.join('\\n'));
  }

  const commit = await requireGit(root, ['rev-parse', '--verify', 'HEAD']);
  const branch = await requireGit(root, ['branch', '--show-current']);
  const packageFile = path.join(root, 'package.json');
  const packageInfo = lstatSync(packageFile);
  if (packageInfo.isSymbolicLink() || !packageInfo.isFile() || packageInfo.size > 256 * 1024) {
    throw new Error('Release package manifest must be a bounded regular file.');
  }
  const manifest = JSON.parse(readFileSync(packageFile, 'utf8'));
  const generatedAt = new Date().toISOString();
  const compactTimestamp = generatedAt.replace(/[-:]/g, '').replace(/\\.\\d{3}Z$/, 'Z');
  const candidateId = randomUUID();
  const shortCommit = commit.trim().slice(0, 8);
  const candidatesDirectory = ensureSafeOutputDirectory(root, path.join('dist', 'candidates'));
  const candidateName = manifest.version + '-' + compactTimestamp + '-' + shortCommit + '-' + candidateId.slice(0, 8);
  const outputDirectory = path.join(candidatesDirectory, candidateName);
  mkdirSync(outputDirectory, { mode: 0o700 });
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'forge-release-candidate-'));
  let complete = false;

  try {
    const pack = npmInvocation(
      ['pack', '--ignore-scripts', '--json', '--pack-destination', temporary],
      root,
    );
    const packed = await runCommand(pack.command, pack.args, { cwd: root });
    let packMetadata;
    try {
      packMetadata = JSON.parse(packed.stdout);
    } catch {
      throw new Error('npm pack did not return valid JSON metadata.');
    }
    if (!Array.isArray(packMetadata) || packMetadata.length !== 1
      || typeof packMetadata[0].filename !== 'string') {
      throw new Error('npm pack did not produce exactly one package archive.');
    }
    const tarballSource = path.join(temporary, path.basename(packMetadata[0].filename));
    const tarballInfo = lstatSync(tarballSource);
    if (!tarballInfo.isFile() || tarballInfo.isSymbolicLink() || tarballInfo.size < 1) {
      throw new Error('npm pack output is not a valid regular archive.');
    }

    const artifacts = [];
    const tarballName = path.basename(packMetadata[0].filename);
    const tarballTarget = path.join(outputDirectory, tarballName);
    copyFileSync(tarballSource, tarballTarget);
    artifacts.push({
      name: tarballName,
      format: 'npm-tarball',
      sizeBytes: statSync(tarballTarget).size,
      sha256: await sha256File(tarballTarget),
    });

    let debianStatus = 'not-available-on-this-platform';
    if (includeDebian && process.platform === 'linux' && manifest.version) {
      const builder = path.join(root, 'scripts', 'build-deb.sh');
      const builderInfo = lstatSync(builder);
      if (builderInfo.isFile() && !builderInfo.isSymbolicLink()) {
        await runCommand('bash', [builder, temporary], { cwd: root });
        const debian = readdirSync(temporary).find((name) => name.endsWith('_all.deb'));
        if (!debian) throw new Error('Debian package builder finished without producing an all-architecture .deb.');
        const debianPath = path.join(temporary, debian);
        const fields = await runCommand('dpkg-deb', ['-f', debianPath, 'Package', 'Version', 'Architecture'], { cwd: root });
        const metadata = fields.stdout.trim().split(/\\r?\\n/);
        if (metadata[0] !== 'forge' || metadata[1] !== manifest.version || metadata[2] !== 'all') {
          throw new Error('Debian package metadata does not match the FORGE release manifest.');
        }
        const target = path.join(outputDirectory, debian);
        copyFileSync(debianPath, target);
        artifacts.push({
          name: debian,
          format: 'debian-package',
          sizeBytes: statSync(target).size,
          sha256: await sha256File(target),
          metadata: { package: metadata[0], version: metadata[1], architecture: metadata[2] },
        });
        debianStatus = 'built';
      }
    }

    const result = {
      schemaVersion: 1,
      candidateId,
      mode: 'local-candidate',
      publishPerformed: false,
      signed: false,
      generatedAt,
      source: { commit: commit.trim(), branch: branch.trim() || 'detached' },
      package: { name: manifest.name || 'forge', version: manifest.version },
      verification: { qualityGate: true, planProfile: 'latest-passing-engine-evaluation' },
      artifacts,
      debianStatus,
      outputDirectory: path.relative(root, outputDirectory).split(path.sep).join('/'),
      publishGates: plan.publishGates,
    };
    const manifestPath = path.join(outputDirectory, 'candidate.json');
    const temporaryManifest = manifestPath + '.' + candidateId + '.tmp';
    writeFileSync(temporaryManifest, JSON.stringify(result, null, 2) + '\\n', { mode: 0o600, flag: 'wx' });
    renameSync(temporaryManifest, manifestPath);
    appendEvidence(root, {
      id: candidateId,
      timestamp: generatedAt,
      platform: process.platform,
      node: process.versions.node,
      correlationId: candidateId,
      type: 'release-candidate',
      status: 'built',
      version: manifest.version,
      sourceCommit: commit.trim(),
      artifactCount: artifacts.length,
      artifacts: artifacts.map(({ name, format, sizeBytes, sha256 }) => ({ name, format, sizeBytes, sha256 })),
      publishPerformed: false,
      signed: false,
    });
    complete = true;
    return result;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
    if (!complete) rmSync(outputDirectory, { recursive: true, force: true });
  }
}
