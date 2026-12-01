import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { setTimeout as sleepDelay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
const PACKAGE_NAME = '@netcore-technologies/forge';
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const MAX_METADATA_BYTES = 5 * 1024 * 1024;

export function inspectRegistryMetadata({ packageName, version, status, metadata } = {}) {
  const errors = [];
  if (packageName !== PACKAGE_NAME) errors.push('Registry preflight only supports the configured FORGE npm package.');
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) errors.push('Registry preflight requires a valid semantic candidate version.');
  if (!Number.isInteger(status) || status < 100 || status > 599) errors.push('Registry returned an invalid HTTP status.');
  if (errors.length) return { ok: false, available: false, packageExists: null, version, errors };
  if (status === 404) {
    return {
      ok: true,
      available: true,
      packageExists: false,
      publishAccessVerified: false,
      version,
      errors: [],
      note: 'The public package record is not visible; npm organisation permissions are not verified by this check.',
    };
  }
  if (status !== 200) {
    return {
      ok: false,
      available: false,
      packageExists: null,
      version,
      errors: ['npm registry returned HTTP ' + status + '; candidate availability is unknown.'],
    };
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return { ok: false, available: false, packageExists: true, version, errors: ['npm registry returned malformed package metadata.'] };
  }
  if (metadata.name !== packageName || !metadata.versions || typeof metadata.versions !== 'object'
    || Array.isArray(metadata.versions)) {
    return {
      ok: false,
      available: false,
      packageExists: true,
      version,
      errors: ['npm registry metadata does not match the requested package or has no versions map.'],
    };
  }
  if (Object.hasOwn(metadata.versions, version)) {
    return {
      ok: true,
      available: false,
      packageExists: true,
      version,
      errors: ['Version ' + packageName + '@' + version + ' already exists in the npm registry.'],
    };
  }
  return { ok: true, available: true, packageExists: true, version, errors: [] };
}

async function readBoundedMetadata(response) {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        const chunk = Buffer.from(item.value);
        total += chunk.length;
        if (total > MAX_METADATA_BYTES) {
          await reader.cancel();
          throw new Error('npm registry metadata exceeds the 5 MiB response limit.');
        }
        chunks.push(chunk);
      }
    } catch (cause) {
      try { await reader.cancel(); } catch { /* preserve the original stream failure */ }
      throw cause;
    }
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
  }
  if (typeof response.arrayBuffer === 'function') {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_METADATA_BYTES) throw new Error('npm registry metadata exceeds the 5 MiB response limit.');
    return JSON.parse(bytes.toString('utf8'));
  }
  if (typeof response.json === 'function') {
    const metadata = await response.json();
    const bytes = Buffer.byteLength(JSON.stringify(metadata), 'utf8');
    if (bytes > MAX_METADATA_BYTES) throw new Error('npm registry metadata exceeds the 5 MiB response limit.');
    return metadata;
  }
  throw new Error('npm registry response has no readable body.');
}

export async function checkNpmRegistryAvailability({
  packageName = PACKAGE_NAME,
  version,
  registryUrl = DEFAULT_REGISTRY,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
  retries = 2,
  retryDelayMs = 250,
  sleep = sleepDelay,
} = {}) {
  if (packageName !== PACKAGE_NAME) throw new Error('Registry preflight only supports ' + PACKAGE_NAME + '.');
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) throw new Error('A valid semantic candidate version is required.');
  const base = new URL(registryUrl);
  if (base.protocol !== 'https:' || base.hostname !== 'registry.npmjs.org' || base.port || base.username || base.password
    || (base.pathname !== '/' && base.pathname !== '')) {
    throw new Error('Registry URL must use the official HTTPS registry.npmjs.org origin.');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30000) {
    throw new RangeError('Registry request timeout must be between 500 and 30000 milliseconds.');
  }
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 5) {
    throw new RangeError('Registry retries must be between 0 and 5.');
  }
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5000) {
    throw new RangeError('Registry retry delay must be between 0 and 5000 milliseconds.');
  }
  if (typeof sleep !== 'function') throw new TypeError('Retry sleep must be a function.');

  const url = new URL(encodeURIComponent(packageName), base.toString().replace(/\/?$/, '/'));
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/vnd.npm.install-v1+json' },
        signal: globalThis.AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (cause) {
      lastError = cause;
      if (attempt >= retries) break;
      await sleep(Math.min(5000, retryDelayMs * (2 ** attempt)));
      continue;
    }
    if (response.status === 404) return inspectRegistryMetadata({ packageName, version, status: 404 });
    if (TRANSIENT_STATUS.has(response.status)) {
      lastError = new Error('npm registry returned HTTP ' + response.status);
      if (attempt < retries) {
        await sleep(Math.min(5000, retryDelayMs * (2 ** attempt)));
        continue;
      }
      break;
    }
    if (response.status !== 200) return inspectRegistryMetadata({ packageName, version, status: response.status });
    const contentLength = Number(response.headers?.get?.('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_METADATA_BYTES) {
      return {
        ok: false,
        available: false,
        packageExists: true,
        version,
        errors: ['npm registry metadata exceeds the 5 MiB response limit.'],
      };
    }
    let metadata;
    try {
      metadata = await readBoundedMetadata(response);
    } catch (cause) {
      return {
        ok: false,
        available: false,
        packageExists: true,
        version,
        errors: [cause.message.startsWith('npm registry metadata exceeds') ? cause.message : 'npm registry returned invalid JSON: ' + cause.message],
      };
    }
    return inspectRegistryMetadata({ packageName, version, status: response.status, metadata });
  }
  return {
    ok: false,
    available: false,
    packageExists: null,
    version,
    errors: ['npm registry availability could not be established after ' + (retries + 1)
      + ' attempt(s): ' + (lastError?.message || 'unknown network error')],
  };
}

export function inspectNpmPublicationGuard(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report) || report.ok !== true) {
    return { ok: false, alreadyPublished: null, errors: report?.errors || ['npm registry availability is unknown.'] };
  }
  if (report.available === true) return { ok: true, alreadyPublished: false, errors: [] };
  if (report.available === false && report.packageExists === true) {
    return { ok: true, alreadyPublished: true, errors: [] };
  }
  return { ok: false, alreadyPublished: null, errors: ['npm registry did not establish whether this exact version is already published.'] };
}

async function run() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const packageJson = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const args = process.argv.slice(2);
  const publicationGuard = args[0] === '--publication-guard';
  const versionArgs = publicationGuard ? args.slice(1) : args;
  if (versionArgs.length !== 2 || versionArgs[0] !== '--version' || !versionArgs[1]) {
    throw new Error('Provide exactly --version VERSION.');
  }
  const version = versionArgs[1];
  if (!publicationGuard && version !== packageJson.version) {
    throw new Error('Candidate version must match package.json (' + packageJson.version + ').');
  }
  const report = await checkNpmRegistryAvailability({ packageName: packageJson.name, version });
  if (publicationGuard) {
    const guard = inspectNpmPublicationGuard(report);
    if (!guard.ok) {
      process.stderr.write(guard.errors.join('\n') + '\n');
      process.exitCode = 1;
      return;
    }
    process.stdout.write('already_published=' + String(guard.alreadyPublished) + '\n');
    return;
  }
  if (!report.ok || !report.available) {
    process.stderr.write(report.errors.join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write('npm registry preflight passed: ' + packageJson.name + '@' + version
    + ' is not currently published. This check did not reserve or publish the version.\n');
  if (report.note) process.stderr.write('Note: ' + report.note + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((cause) => {
    process.stderr.write('npm registry preflight failed: ' + cause.message + '\n');
    process.exitCode = 1;
  });
}
