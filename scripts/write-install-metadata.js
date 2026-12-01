import {
  constants, closeSync, fstatSync, lstatSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const PACKAGE_NAME = '@netcore-technologies/forge';
const REPOSITORY = 'https://github.com/NetCore-Technologies/FORGE.git';

export function writeInstallMetadata({ packageRoot, source = 'installer', ref, commit, prefix }) {
  if (typeof packageRoot !== 'string' || !path.isAbsolute(packageRoot)) throw new TypeError('An absolute package root is required.');
  if (!['installer', 'apt', 'npm'].includes(source)) throw new TypeError('Unsupported installation source.');
  if (typeof ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(ref) || ref.includes('..') || ref.includes('//')) {
    throw new TypeError('A safe installation ref is required.');
  }
  const rootInfo = lstatSync(packageRoot);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) throw new Error('Package root must be a real directory.');
  const manifestPath = path.join(packageRoot, 'package.json');
  let descriptor;
  let manifest;
  try {
    descriptor = openSync(manifestPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > 1024 * 1024) throw new Error('Package manifest exceeds its size limit.');
    manifest = JSON.parse(readFileSync(descriptor, 'utf8'));
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
  if (manifest.name !== PACKAGE_NAME) throw new Error('Metadata can only be written for the FORGE package.');
  const channel = source === 'apt' || ref === 'main' || /^v\d+\.\d+\.\d+/.test(ref) ? 'stable'
    : ref === 'latest/beta' ? 'beta'
      : ref === 'latest/nightly' ? 'nightly'
        : ref === 'latest/development' ? 'development' : 'custom';
  const metadata = {
    schemaVersion: 1, source, channel, ref,
    commit: /^[a-f0-9]{40}$/i.test(String(commit || '')) ? commit : null,
    prefix: typeof prefix === 'string' && path.isAbsolute(prefix) ? prefix : null,
    repository: REPOSITORY,
    installedAt: new Date().toISOString(),
  };
  const destination = path.join(packageRoot, '.forge-install.json');
  try {
    const existing = lstatSync(destination);
    if (existing.isSymbolicLink() || !existing.isFile()) throw new Error('Existing metadata is not a regular file.');
  } catch (cause) { if (cause?.code !== 'ENOENT') throw cause; }
  const temporary = destination + '.' + process.pid + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temporary, destination);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* retain the original error */ }
    throw cause;
  }
  return metadata;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const [packageRoot, source, ref, commit, prefix] = process.argv.slice(2);
  try {
    writeInstallMetadata({ packageRoot, source, ref, commit, prefix });
    process.stdout.write('Recorded FORGE installation channel ' + ref + '.\n');
  } catch (cause) {
    process.stderr.write('Could not record FORGE installation metadata: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
