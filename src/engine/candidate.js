import {
  copyFileSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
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
import { readRegularFile } from '../safe-fs.js';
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

function releaseCommandEnvironment() {
  const temporaryDirectory = os.tmpdir();
  if (process.platform === 'win32') {
    const windowsDirectory = 'C:\\Windows';
    const nodeDirectory = path.dirname(realpathSync(process.execPath));
    return {
      PATH: [
        nodeDirectory,
        path.join(windowsDirectory, 'System32'),
        windowsDirectory,
        path.join(windowsDirectory, 'System32', 'Wbem'),
        'C:\\Program Files\\Git\\cmd',
        'C:\\Program Files\\Git\\bin',
      ].join(path.delimiter),
      SystemRoot: windowsDirectory,
      WINDIR: windowsDirectory,
      TEMP: temporaryDirectory,
      TMP: temporaryDirectory,
      USERPROFILE: os.homedir(),
    };
  }
  return {
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: os.homedir(),
    TMPDIR: temporaryDirectory,
    TMP: temporaryDirectory,
    TEMP: temporaryDirectory,
    LANG: 'C.UTF-8',
  };
}

function resolveSystemTool(name) {
  const candidates = process.platform === 'win32'
    ? name === 'git'
      ? [
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files\\Git\\bin\\git.exe',
        'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
      ]
      : name === 'bash'
        ? ['C:\\Program Files\\Git\\bin\\bash.exe']
        : []
    : name === 'git'
      ? ['/usr/bin/git', '/bin/git', '/usr/local/bin/git']
      : name === 'bash'
        ? ['/usr/bin/bash', '/bin/bash']
        : name === 'dpkg-deb'
          ? ['/usr/bin/dpkg-deb', '/bin/dpkg-deb']
          : [];
  for (const candidate of candidates) {
    try {
      const resolved = realpathSync(candidate);
      const info = lstatSync(resolved);
      if (info.isFile() && !info.isSymbolicLink()) return resolved;
    } catch (cause) {
      if (cause?.code !== 'ENOENT' && cause?.code !== 'ENOTDIR') throw cause;
    }
  }
  throw new Error('A trusted ' + name + ' executable was not found in the supported system locations.');
}

function resolveNpmCli() {
  const nodeDirectory = path.dirname(realpathSync(process.execPath));
  const candidates = [
    path.join(nodeDirectory, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(nodeDirectory, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(nodeDirectory, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(nodeDirectory, '..', 'share', 'nodejs', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const candidate of candidates) {
    try {
      const info = lstatSync(candidate);
      if (info.isFile() && !info.isSymbolicLink()) return candidate;
    } catch (cause) {
      if (cause?.code !== 'ENOENT' && cause?.code !== 'ENOTDIR') throw cause;
    }
  }
  throw new Error('The trusted npm CLI bundled with this Node.js installation could not be located.');
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: releaseCommandEnvironment(),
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
      globalThis.clearTimeout(timeout);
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
    const timeout = globalThis.setTimeout(() => {
      child.kill('SIGTERM');
      globalThis.setTimeout(() => {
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
  const command = resolveSystemTool('git');
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env: releaseCommandEnvironment(),
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      shell: false,
    });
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
  return {
    command: realpathSync(process.execPath),
    args: [resolveNpmCli(), ...args],
    cwd,
  };
}

export function createReleaseCandidatePlan(projectRoot) {
  const root = path.resolve(projectRoot || '');
  const deployment = createDeploymentPlan(root);
  const candidateGateIds = ['manifest', 'lockfile', 'runtime', 'release-pipeline', 'apt-pipeline', 'verification', 'git'];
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

function readBoundedJson(file, maxBytes = 16 * 1024 * 1024) {
  return JSON.parse(readRegularFile(file, {
    label: 'Release metadata',
    minBytes: 1,
    maxBytes,
    encoding: 'utf8',
  }));
}

function npmPackageUrl(name, version) {
  const value = String(name || 'forge');
  const safeName = value.startsWith('@')
    ? '%40' + value.slice(1).split('/').map((part) => encodeURIComponent(part)).join('/')
    : encodeURIComponent(value);
  return 'pkg:npm/' + safeName + '@' + encodeURIComponent(String(version || '0.0.0'));
}

function buildCycloneDxSbom(root, manifest, generatedAt) {
  const lockPath = path.join(root, 'package-lock.json');
  let lock = null;
  try { lock = readBoundedJson(lockPath); } catch (cause) {
    if (cause?.code !== 'ENOENT') throw cause;
  }
  const packages = lock && lock.packages && typeof lock.packages === 'object' ? lock.packages : {};
  const rootRef = npmPackageUrl(manifest.name || 'forge', manifest.version || '0.0.0');
  const records = [];
  const packageRefs = new Map();

  for (const [packagePath, entry] of Object.entries(packages)) {
    if (!packagePath || !entry || typeof entry !== 'object' || !entry.version) continue;
    const marker = packagePath.lastIndexOf('node_modules/');
    const name = entry.name || (marker >= 0 ? packagePath.slice(marker + 'node_modules/'.length) : '');
    if (!name || !/^(?:@[^/]+\/)?[^/]+$/.test(name)) continue;
    const purl = npmPackageUrl(name, entry.version);
    if (purl === rootRef) continue;
    const component = {
      type: 'library',
      name,
      version: String(entry.version),
      'bom-ref': purl,
      purl,
      scope: entry.dev ? 'optional' : 'required',
    };
    if (typeof entry.license === 'string' && entry.license.length <= 128) {
      component.licenses = [{ license: { name: entry.license } }];
    }
    if (typeof entry.resolved === 'string' && /^https:\/\//i.test(entry.resolved)) {
      component.externalReferences = [{ type: 'distribution', url: entry.resolved }];
    }
    if (typeof entry.integrity === 'string') {
      const sha512 = entry.integrity.split(/\s+/).find((value) => value.startsWith('sha512-'));
      if (sha512) {
        const digest = Buffer.from(sha512.slice(7), 'base64');
        if (digest.length === 64) component.hashes = [{ alg: 'SHA-512', content: digest.toString('hex') }];
      }
    }
    records.push({ packagePath, entry, component });
    packageRefs.set(packagePath, purl);
  }

  const resolveDependency = (fromPackagePath, dependencyName) => {
    let base = fromPackagePath;
    for (let depth = 0; depth < 32; depth += 1) {
      const candidate = base
        ? base + '/node_modules/' + dependencyName
        : 'node_modules/' + dependencyName;
      if (packageRefs.has(candidate)) return packageRefs.get(candidate);
      const parent = base.lastIndexOf('/node_modules/');
      if (parent >= 0) {
        base = base.slice(0, parent);
      } else if (base.startsWith('node_modules/')) {
        base = '';
      } else {
        break;
      }
    }
    return null;
  };

  const components = records.map((record) => record.component);
  const dependencies = records.map(({ packagePath, entry, component }) => {
    const names = [
      ...Object.keys(entry.dependencies || {}),
      ...Object.keys(entry.optionalDependencies || {}),
    ];
    return {
      ref: component['bom-ref'],
      dependsOn: [...new Set(names.map((name) => resolveDependency(packagePath, name)).filter(Boolean))],
    };
  });
  const rootEntry = packages[''] && typeof packages[''] === 'object' ? packages[''] : {};
  const rootDependencyNames = [
    ...new Set([
      ...Object.keys(manifest.dependencies || {}),
      ...Object.keys(manifest.optionalDependencies || {}),
      ...Object.keys(rootEntry.dependencies || {}),
      ...Object.keys(rootEntry.optionalDependencies || {}),
    ]),
  ];
  const rootDependencies = [...new Set(
    rootDependencyNames.map((name) => resolveDependency('', name)).filter(Boolean)
  )];
  dependencies.unshift({ ref: rootRef, dependsOn: rootDependencies });

  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: 'urn:uuid:' + randomUUID(),
    version: 1,
    metadata: {
      timestamp: generatedAt,
      tools: { components: [{ type: 'application', name: 'FORGE', version: manifest.version || '0.0.0' }] },
      component: {
        type: 'application',
        name: manifest.name || 'forge',
        version: manifest.version || '0.0.0',
        'bom-ref': rootRef,
        purl: rootRef,
      },
      properties: [
        { name: 'forge:candidate:publish-performed', value: 'false' },
        { name: 'forge:candidate:signed', value: 'false' },
        { name: 'forge:source:package-lock-present', value: String(Boolean(lock)) },
      ],
    },
    components,
    dependencies,
  };
}

async function writeCandidateArtifact(outputDirectory, name, format, data) {
  const target = path.join(outputDirectory, name);
  writeFileSync(target, data, { mode: 0o600, flag: 'wx' });
  const info = lstatSync(target);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('Candidate metadata artifact is not a regular file.');
  return {
    name,
    format,
    sizeBytes: info.size,
    sha256: await sha256File(target),
  };
}

function readCandidateVerificationHistory(directory, candidateId) {
  const records = [];
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return records;
  }
  const names = entries
    .filter((entry) => entry.isFile() && /^verification-[0-9]{13}-[0-9a-f-]{36}\.json$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse()
    .slice(0, 20);
  for (const name of names) {
    try {
      const file = path.join(directory, name);
      const record = JSON.parse(readRegularFile(file, {
        label: 'Candidate verification record',
        minBytes: 1,
        maxBytes: 128 * 1024,
        encoding: 'utf8',
      }));
      if (record.schemaVersion !== 1 || record.candidateId !== candidateId
        || typeof record.checkedAt !== 'string' || Number.isNaN(Date.parse(record.checkedAt))
        || typeof record.valid !== 'boolean' || record.signed !== false
        || record.publishPerformed !== false || !Array.isArray(record.checks)
        || record.checks.length > 200
        || !record.checks.every((check) => (
          check && typeof check.id === 'string'
          && ['passed', 'failed'].includes(check.status)
          && typeof check.detail === 'string'
        ))) continue;
      records.push(record);
    } catch {
      // Malformed or partially written history is ignored.
    }
  }
  return records.sort((left, right) => right.checkedAt.localeCompare(left.checkedAt)).slice(0, 20);
}

function persistCandidateVerification(outputDirectory, verification) {
  const directoryInfo = lstatSync(outputDirectory);
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
    throw new Error('Candidate verification history must be stored inside a real candidate directory.');
  }
  const record = {
    schemaVersion: 1,
    candidateId: verification.candidateId,
    checkedAt: verification.checkedAt,
    valid: verification.valid,
    signed: false,
    publishPerformed: false,
    artifactCount: verification.artifactCount,
    checks: verification.checks.map((check) => ({
      id: check.id.slice(0, 180),
      status: check.status,
      detail: check.detail.slice(0, 1000),
    })),
  };
  const content = JSON.stringify(record, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > 128 * 1024) {
    throw new RangeError('Candidate verification record exceeds the 128 KiB size limit.');
  }
  const filename = 'verification-' + Date.now() + '-' + randomUUID() + '.json';
  const target = path.join(outputDirectory, filename);
  const temporary = path.join(outputDirectory, '.verification-' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    const temporaryInfo = lstatSync(temporary);
    if (temporaryInfo.isSymbolicLink() || !temporaryInfo.isFile() || temporaryInfo.size > 128 * 1024) {
      throw new Error('Temporary candidate verification record is not a safe regular file.');
    }
    renameSync(temporary, target);
    const savedInfo = lstatSync(target);
    if (savedInfo.isSymbolicLink() || !savedInfo.isFile()) {
      throw new Error('Saved candidate verification record is not a safe regular file.');
    }
  } finally {
    rmSync(temporary, { force: true });
  }
  return { filename, sizeBytes: Buffer.byteLength(content, 'utf8') };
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
      const candidate = JSON.parse(readRegularFile(manifestPath, {
        label: 'Candidate manifest',
        minBytes: 1,
        maxBytes: 256 * 1024,
        encoding: 'utf8',
      }));
      if (candidate.schemaVersion !== 1 || candidate.mode !== 'local-candidate'
        || candidate.publishPerformed !== false || candidate.signed !== false
        || typeof candidate.candidateId !== 'string' || !Array.isArray(candidate.artifacts)
        || !candidate.artifacts.every((artifact) => (
          typeof artifact.name === 'string' && path.basename(artifact.name) === artifact.name
          && /^[a-f0-9]{64}$/i.test(artifact.sha256 || '')
          && Number.isSafeInteger(artifact.sizeBytes) && artifact.sizeBytes > 0
        ))) continue;
      const verificationHistory = readCandidateVerificationHistory(directory, candidate.candidateId);
      results.push({
        ...candidate,
        verificationHistory,
        lastVerification: verificationHistory[0] || null,
      });
    } catch {
      // Partial or manually edited manifests are not treated as trusted candidates.
    }
  }
  return results.sort((left, right) => String(right.generatedAt).localeCompare(String(left.generatedAt)))
    .slice(0, limit);
}

export async function verifyReleaseCandidate(projectRoot, candidateId) {
  if (typeof candidateId !== 'string' || !/^[0-9a-f-]{36}$/i.test(candidateId)) {
    throw new TypeError('A valid release candidate ID is required.');
  }
  const suppliedRoot = path.resolve(projectRoot || '');
  const rootInfo = lstatSync(suppliedRoot);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error('Release candidate workspace must be a real directory, not a symlink.');
  }
  const root = realpathSync(suppliedRoot);
  const candidate = listReleaseCandidates(root, 50).find((entry) => entry.candidateId === candidateId);
  if (!candidate) throw new Error('Release candidate manifest was not found or did not pass basic validation.');

  const checks = [];
  const fail = (id, detail) => checks.push({ id, status: 'failed', detail });
  const pass = (id, detail) => checks.push({ id, status: 'passed', detail });
  const outputDirectory = path.resolve(root, candidate.outputDirectory);
  const relative = path.relative(root, outputDirectory);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Candidate output directory escapes the workspace.');
  }
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    const info = lstatSync(current);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('Candidate output directories must be real directories, not symlinks.');
    }
  }

  const manifestPath = path.join(outputDirectory, 'candidate.json');
  const diskManifest = readBoundedJson(manifestPath, 256 * 1024);
  if (diskManifest.candidateId !== candidate.candidateId
    || diskManifest.outputDirectory !== candidate.outputDirectory
    || diskManifest.source?.commit !== candidate.source?.commit
    || diskManifest.generatedAt !== candidate.generatedAt) {
    fail('candidate-manifest', 'Candidate manifest identity or source metadata does not match the indexed candidate.');
  } else {
    pass('candidate-manifest', 'Candidate manifest identity, version and source commit are consistent.');
  }

  const verified = [];
  for (const artifact of candidate.artifacts) {
    const artifactPath = path.join(outputDirectory, artifact.name);
    try {
      const info = lstatSync(artifactPath);
      if (info.isSymbolicLink() || !info.isFile()) {
        fail('artifact:' + artifact.name, 'Artifact is not a regular file.');
        continue;
      }
      if (info.size !== artifact.sizeBytes) {
        fail('artifact:' + artifact.name, 'Artifact size differs from candidate manifest.');
        continue;
      }
      const actualHash = await sha256File(artifactPath);
      if (actualHash !== artifact.sha256) {
        fail('artifact:' + artifact.name, 'Artifact SHA-256 differs from candidate manifest.');
        continue;
      }
      verified.push(artifact);
      pass('artifact:' + artifact.name, 'SHA-256 and byte size verified.');
    } catch (cause) {
      fail('artifact:' + artifact.name, cause?.code === 'ENOENT'
        ? 'Artifact is missing from candidate output.' : 'Artifact could not be safely read.');
    }
  }

  const sbomArtifact = verified.find((artifact) => artifact.format === 'cyclonedx-sbom');
  if (sbomArtifact) {
    try {
      const sbom = readBoundedJson(path.join(outputDirectory, sbomArtifact.name), 16 * 1024 * 1024);
      if (sbom.bomFormat !== 'CycloneDX' || sbom.specVersion !== '1.5'
        || sbom.metadata?.component?.version !== candidate.package.version
        || !Array.isArray(sbom.components) || !Array.isArray(sbom.dependencies)) {
        fail('sbom', 'CycloneDX SBOM is incomplete or describes a different package version.');
      } else {
        pass('sbom', 'CycloneDX 1.5 document and package identity verified.');
      }
    } catch {
      fail('sbom', 'CycloneDX SBOM is missing or invalid JSON.');
    }
  } else {
    fail('sbom', 'CycloneDX SBOM artifact is missing or failed checksum verification.');
  }

  const provenanceArtifact = verified.find((artifact) => artifact.format === 'slsa-provenance');
  if (provenanceArtifact) {
    try {
      const provenance = readBoundedJson(path.join(outputDirectory, provenanceArtifact.name), 2 * 1024 * 1024);
      const expectedSubjects = candidate.artifacts
        .filter((artifact) => artifact.format !== 'slsa-provenance')
        .map((artifact) => artifact.name + ':' + artifact.sha256).sort();
      const actualSubjects = Array.isArray(provenance.subject)
        ? provenance.subject.map((item) => item.name + ':' + item.digest?.sha256).sort()
        : [];
      const predicate = provenance.predicate;
      const sourceCommit = predicate?.buildDefinition?.resolvedDependencies?.[0]?.digest?.gitCommit;
      if (provenance._type !== 'https://in-toto.io/Statement/v1'
        || provenance.predicateType !== 'https://slsa.dev/provenance/v1'
        || sourceCommit !== candidate.source.commit
        || predicate?.buildDefinition?.internalParameters?.signed !== false
        || predicate?.buildDefinition?.internalParameters?.publishPerformed !== false
        || !predicate?.runDetails?.builder?.id
        || JSON.stringify(actualSubjects) !== JSON.stringify(expectedSubjects)) {
        fail('provenance', 'SLSA provenance source commit, subjects or publication claims do not match the candidate.');
      } else {
        pass('provenance', 'SLSA provenance source commit and artifact subject hashes verified.');
      }
    } catch {
      fail('provenance', 'SLSA provenance artifact is missing or invalid JSON.');
    }
  } else {
    fail('provenance', 'SLSA provenance artifact is missing or failed checksum verification.');
  }

  const verification = {
    schemaVersion: 1,
    candidateId: candidate.candidateId,
    package: candidate.package,
    source: candidate.source,
    checkedAt: new Date().toISOString(),
    valid: checks.length > 0 && checks.every((check) => check.status === 'passed'),
    signed: false,
    publishPerformed: false,
    artifactCount: candidate.artifacts.length,
    checks,
  };
  const verificationRecord = persistCandidateVerification(outputDirectory, verification);
  return {
    ...verification,
    verificationRecord: {
      saved: true,
      filename: verificationRecord.filename,
      sizeBytes: verificationRecord.sizeBytes,
    },
  };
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
    throw new Error('Release candidate build is blocked:\n' + blocked.join('\n'));
  }

  const commit = await requireGit(root, ['rev-parse', '--verify', 'HEAD']);
  const branch = await requireGit(root, ['branch', '--show-current']);
  const packageFile = path.join(root, 'package.json');
  const manifest = readBoundedJson(packageFile, 256 * 1024);
  const generatedAt = new Date().toISOString();
  const compactTimestamp = generatedAt.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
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
        await runCommand(resolveSystemTool('bash'), [builder, temporary], { cwd: root });
        const debian = readdirSync(temporary).find((name) => name.endsWith('_all.deb'));
        if (!debian) throw new Error('Debian package builder finished without producing an all-architecture .deb.');
        const debianPath = path.join(temporary, debian);
        const fields = await runCommand(resolveSystemTool('dpkg-deb'), ['-f', debianPath, 'Package', 'Version', 'Architecture'], { cwd: root });
        const metadata = fields.stdout.trim().split(/\r?\n/);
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

    const sbom = buildCycloneDxSbom(root, manifest, generatedAt);
    const sbomArtifact = await writeCandidateArtifact(
      outputDirectory,
      'sbom.cdx.json',
      'cyclonedx-sbom',
      JSON.stringify(sbom, null, 2) + '\n'
    );
    artifacts.push(sbomArtifact);

    const finishedAt = new Date().toISOString();
    const provenance = {
      _type: 'https://in-toto.io/Statement/v1',
      subject: artifacts.map((artifact) => ({
        name: artifact.name,
        digest: { sha256: artifact.sha256 },
      })),
      predicateType: 'https://slsa.dev/provenance/v1',
      predicate: {
        buildDefinition: {
          buildType: 'https://netcore-technologies.github.io/FORGE/build-types/local-candidate/v1',
          externalParameters: {
            command: 'forge engine package --confirm',
            includeDebian: Boolean(includeDebian),
            lifecycleScriptsDisabled: true,
          },
          internalParameters: { publishPerformed: false, signed: false },
          resolvedDependencies: [{
            uri: 'git+https://github.com/NetCore-Technologies/FORGE',
            digest: { gitCommit: commit.trim() },
          }],
        },
        runDetails: {
          builder: { id: 'https://github.com/NetCore-Technologies/FORGE/actions/local-candidate' },
          metadata: {
            invocationId: candidateId,
            startedOn: generatedAt,
            finishedOn: finishedAt,
          },
          byproducts: [{
            name: 'sbom.cdx.json',
            digest: { sha256: sbomArtifact.sha256 },
          }],
        },
      },
    };
    const provenanceArtifact = await writeCandidateArtifact(
      outputDirectory,
      'provenance.slsa.json',
      'slsa-provenance',
      JSON.stringify(provenance, null, 2) + '\n'
    );
    artifacts.push(provenanceArtifact);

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
    writeFileSync(temporaryManifest, JSON.stringify(result, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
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
