import {
  closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync,
  readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const FORGE_REPOSITORY = 'https://github.com/NetCore-Technologies/FORGE.git';
const API = 'https://api.github.com/repos/NetCore-Technologies/FORGE';
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function run(command, args, { cwd, env = process.env, timeout = 30_000, spawn = spawnSync } = {}) {
  const result = spawn(command, args, {
    cwd, env, encoding: 'utf8', stdio: 'pipe', timeout,
    windowsHide: true, maxBuffer: 1024 * 1024,
  });
  if (result.error) throw new Error(command + ' could not start: ' + result.error.message);
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || '').trim().slice(-1800);
    throw new Error(command + ' failed (' + result.status + ')' + (detail ? ': ' + detail : '.'));
  }
  return String(result.stdout || '').trim();
}

function isFile(file) {
  try {
    const info = lstatSync(file);
    return info.isFile() && !info.isSymbolicLink();
  } catch (cause) {
    if (cause?.code === 'ENOENT' || cause?.code === 'EACCES' || cause?.code === 'EPERM') return false;
    throw cause;
  }
}

function isDirectory(file) {
  try {
    const info = lstatSync(file);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch (cause) {
    if (cause?.code === 'ENOENT' || cause?.code === 'EACCES' || cause?.code === 'EPERM') return false;
    throw cause;
  }
}

function readMetadata(packageRoot) {
  const file = path.join(packageRoot, '.forge-install.json');
  if (!isFile(file)) return null;
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > 16 * 1024) throw new Error('metadata exceeds its 16 KiB limit');
    const value = JSON.parse(readFileSync(descriptor, 'utf8'));
    if (value?.schemaVersion !== 1 || !['installer', 'apt', 'npm'].includes(value.source)
      || value.repository !== FORGE_REPOSITORY) return null;
    return value;
  } catch (cause) {
    if (cause?.code === 'ENOENT') return null;
    throw new Error('FORGE installation metadata is invalid: ' + cause.message);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function npmPrefix(packageRoot) {
  const segments = path.resolve(packageRoot).split(path.sep);
  const index = segments.lastIndexOf('node_modules');
  if (index < 1) return null;
  const modules = segments.slice(0, index + 1).join(path.sep) || path.sep;
  const parent = path.dirname(modules);
  return path.basename(parent).toLowerCase() === 'lib' ? path.dirname(parent) : parent;
}

function officialRemote(remote) {
  return String(remote || '').trim()
    .replace(/^git@github\.com:/i, 'https://github.com/')
    .replace(/^ssh:\/\/git@github\.com\//i, 'https://github.com/')
    .replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase()
    === 'https://github.com/netcore-technologies/forge';
}

function channelFor(ref) {
  if (ref === 'main' || /^v\d+\.\d+\.\d+/.test(String(ref || ''))) return 'stable';
  if (['latest/beta', 'latest/nightly', 'latest/development'].includes(ref)) return ref.slice('latest/'.length);
  return 'custom';
}

export function detectInstallation({
  packageRoot = DEFAULT_ROOT, platform = process.platform, spawn = spawnSync,
} = {}) {
  const root = path.resolve(packageRoot);
  const metadata = readMetadata(root);
  if (metadata) return {
    source: metadata.source,
    channel: metadata.channel || channelFor(metadata.ref),
    ref: metadata.ref || 'main',
    commit: metadata.commit || null,
    prefix: metadata.prefix || npmPrefix(root),
    packageRoot: root,
    managed: true,
    repository: FORGE_REPOSITORY,
  };

  if (platform === 'linux' && (root === '/usr/lib/forge' || root.startsWith('/usr/lib/forge' + path.sep))) {
    return { source: 'apt', channel: 'stable', ref: 'stable', commit: null, prefix: '/usr', packageRoot: root, managed: true };
  }
  if (isDirectory(path.join(root, '.git')) || isFile(path.join(root, '.git'))) {
    let remote = '', ref = '', commit = '';
    try { remote = run('git', ['-C', root, 'remote', 'get-url', 'origin'], { spawn }); } catch { /* unavailable */ }
    try { ref = run('git', ['-C', root, 'branch', '--show-current'], { spawn }); } catch { /* detached */ }
    try { commit = run('git', ['-C', root, 'rev-parse', 'HEAD'], { spawn }); } catch { /* unavailable */ }
    return {
      source: 'source', channel: channelFor(ref), ref: ref || null, commit: commit || null,
      prefix: null, packageRoot: root, managed: officialRemote(remote), repository: remote || null,
    };
  }
  if (root.split(path.sep).includes('node_modules')) {
    const prefix = npmPrefix(root);
    return { source: 'npm', channel: 'stable', ref: 'main', commit: null, prefix, packageRoot: root, managed: Boolean(prefix) };
  }
  return {
    source: 'unknown', channel: 'unknown', ref: null, commit: null, prefix: null,
    packageRoot: root, managed: false, message: 'Installation source is not recognised; no update command will be run.',
  };
}

async function fetchJson(url, fetchImplementation) {
  const response = await fetchImplementation(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'FORGE-updater' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('GitHub update check failed with HTTP ' + response.status + '.');
  return response.json();
}

function compareVersions(left, right) {
  const parse = (value) => String(value || '').replace(/^v/, '').split(/[+-]/, 1)[0].split('.').map(Number);
  const a = parse(left), b = parse(right);
  if (!a.length || !b.length || [...a, ...b].some((part) => !Number.isSafeInteger(part))) return null;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export async function checkForUpdates({
  packageRoot = DEFAULT_ROOT,
  version = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version,
  platform = process.platform,
  spawn = spawnSync,
  fetchImplementation = globalThis.fetch,
} = {}) {
  const installation = detectInstallation({ packageRoot, platform, spawn });
  const status = {
    currentVersion: version,
    installation,
    supported: installation.managed,
    updateAvailable: false,
    target: null,
    checkedAt: new Date().toISOString(),
    message: installation.message || '',
  };
  if (!installation.managed) return status;

  if (installation.source === 'apt') {
    try {
      const policy = run('apt-cache', ['policy', 'forge'], { spawn });
      const installed = /^\s*Installed:\s*(\S+)/m.exec(policy)?.[1] || version;
      const candidate = /^\s*Candidate:\s*(\S+)/m.exec(policy)?.[1] || installed;
      status.currentVersion = installed;
      status.target = { version: candidate, ref: 'stable' };
      status.updateAvailable = candidate !== '(none)' && candidate !== installed;
      status.message = status.updateAvailable ? 'A newer FORGE package is available through APT.' : 'The APT candidate matches the installed version.';
    } catch (cause) {
      status.message = 'Unable to inspect APT candidate: ' + cause.message;
    }
    return status;
  }

  if (installation.source === 'npm') {
    try {
      const latest = run('npm', ['view', '@netcore-technologies/forge', 'version', '--json'], { spawn, timeout: 30_000 });
      const npmVersion = String(JSON.parse(latest)).replace(/^v/, '');
      status.target = { version: npmVersion, ref: 'latest' };
      const comparison = compareVersions(npmVersion, version);
      status.updateAvailable = comparison === null || comparison > 0;
      status.message = status.updateAvailable ? 'A newer npm registry package is available.' : 'The npm registry package matches this version.';
    } catch (cause) {
      status.message = 'Unable to query the npm registry: ' + cause.message;
    }
    return status;
  }
  const stable = installation.channel === 'stable' || installation.ref === 'main';
  const remote = await fetchJson(
    stable ? API + '/releases/latest' : API + '/commits/' + encodeURIComponent(installation.ref || 'main'),
    fetchImplementation,
  );
  const target = stable
    ? { version: String(remote.tag_name || '').replace(/^v/, ''), ref: remote.tag_name, commit: remote.target_commitish || null }
    : { version, ref: installation.ref, commit: remote.sha || null };
  if (!target.ref || (!stable && !target.commit)) throw new Error('GitHub returned incomplete FORGE update metadata.');
  status.target = target;
  const versionComparison = compareVersions(target.version, version);
  status.updateAvailable = stable
    ? versionComparison === null || versionComparison > 0
    : installation.commit && target.commit
      ? installation.commit !== target.commit
      : true;
  status.message = status.updateAvailable
    ? 'An update is available on the ' + installation.channel + ' channel.'
    : 'FORGE is up to date on the ' + installation.channel + ' channel.';
  return status;
}

export async function applyUpdate({
  status, packageRoot = status?.installation?.packageRoot,
  platform = process.platform, env = process.env, spawn = spawnSync,
} = {}) {
  if (!status?.installation?.managed || !status.updateAvailable || !status.target) {
    throw new Error('No supported FORGE update is currently available.');
  }
  const installation = status.installation;
  if (installation.source === 'apt') {
    const privileged = typeof process.getuid === 'function' && process.getuid() === 0;
    const prefix = privileged ? [] : ['apt-get'];
    const command = privileged ? 'apt-get' : 'sudo';
    run(command, [...prefix, 'update'], { env, spawn, timeout: 300_000 });
    run(command, [...prefix, 'install', '--yes', '--only-upgrade', 'forge'], { env, spawn, timeout: 300_000 });
    return { updated: true, source: 'apt', message: 'APT updated FORGE. Restart the Control Center to load the new version.' };
  }

  if (installation.source === 'source') {
    if (!installation.ref || !officialRemote(installation.repository)) {
      throw new Error('Only a named branch from the official FORGE remote can be updated.');
    }
    const dirty = run('git', ['-C', packageRoot, 'status', '--porcelain'], { env, spawn });
    if (dirty) throw new Error('The source checkout has local changes. Commit or stash them before updating.');
    run('git', ['-C', packageRoot, 'fetch', '--prune', 'origin', installation.ref], { env, spawn, timeout: 120_000 });
    run('git', ['-C', packageRoot, 'merge', '--ff-only', 'FETCH_HEAD'], { env, spawn, timeout: 120_000 });
    return { updated: true, source: 'source', message: 'The source checkout was fast-forwarded. Reinstall dependencies and rebuild before restarting.' };
  }

  if (installation.source === 'npm') {
    run('npm', ['install', '--global', '@netcore-technologies/forge@latest', '--no-audit', '--no-fund'], { env, spawn, timeout: 300_000 });
    return { updated: true, source: 'npm', message: 'The npm package was updated. Restart the Control Center to load the new version.' };
  }

  if (installation.source === 'installer') {
    const prefix = installation.prefix;
    const ref = status.target.ref;
    if (!prefix || !path.isAbsolute(prefix)) throw new Error('The global npm prefix could not be resolved safely.');
    if (typeof ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(ref) || ref.includes('..') || ref.includes('//')) {
      throw new Error('The selected FORGE update ref is invalid.');
    }
    const work = mkdtempSync(path.join(os.tmpdir(), 'forge-update-'));
    try {
      const checkout = path.join(work, 'FORGE');
      run('git', ['clone', '--depth', '1', '--single-branch', '--branch', ref, FORGE_REPOSITORY, checkout], { env, spawn, timeout: 180_000 });
      run('npm', ['--prefix', checkout, 'run', 'build'], { env, spawn, timeout: 300_000 });
      run('npm', ['install', '--global', '--prefix', prefix, checkout, '--no-audit', '--no-fund'], { env, spawn, timeout: 300_000 });
      const commit = run('git', ['-C', checkout, 'rev-parse', 'HEAD'], { env, spawn });
      const modules = run('npm', ['root', '--global', '--prefix', prefix], { env, spawn });
      run(process.execPath, [path.join(checkout, 'scripts', 'write-install-metadata.js'),
        path.join(modules, '@netcore-technologies', 'forge'), 'installer', ref, commit, prefix], { env, spawn });
      return { updated: true, source: installation.source, ref, commit, message: 'FORGE was updated from ' + ref + '. Restart the Control Center and open a new terminal.' };
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    }
  }
  throw new Error('This installation source does not support automatic updates.');
}
