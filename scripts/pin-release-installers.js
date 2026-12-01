import {
  constants,
  lstatSync,
  closeSync,
  fstatSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { openNoFollowSync } from '../src/safe-fs.js';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const MAX_INSTALLER_BYTES = 256 * 1024;
const SEMVER_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const INSTALLERS = Object.freeze([
  Object.freeze({
    file: 'forge-install.sh',
    marker: 'INSTALL_REF="${FORGE_INSTALL_REF:-latest/development}"',
    replacement: (tag) => 'INSTALL_REF="${FORGE_INSTALL_REF:-' + tag + '}"',
  }),
  Object.freeze({
    file: 'forge-install.ps1',
    marker: "$installRef = if ($env:FORGE_INSTALL_REF) { $env:FORGE_INSTALL_REF } else { 'latest/development' }",
    replacement: (tag) => "$installRef = if ($env:FORGE_INSTALL_REF) { $env:FORGE_INSTALL_REF } else { '" + tag + "' }",
  }),
]);

function readInstaller(file) {
  const descriptor = openNoFollowSync(file, { label: 'Release installer', flags: constants.O_RDONLY });
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size > MAX_INSTALLER_BYTES) {
      throw new Error('Release installer must be a regular non-symlink file under 256 KiB.');
    }
    const content = readFileSync(descriptor, 'utf8');
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || Buffer.byteLength(content, 'utf8') !== after.size) {
      throw new Error('Release installer changed while being read.');
    }
    return { content, mode: opened.mode & 0o777 };
  } finally {
    closeSync(descriptor);
  }
}

function pinInstallerContent(content, { marker, replacement, tag, file }) {
  const matches = content.split(marker).length - 1;
  if (matches !== 1) {
    throw new Error(file + ' must contain exactly one development-ref default; found ' + matches + '.');
  }
  const pinned = content.replace(marker, replacement(tag));
  if (pinned.includes(marker) || !pinned.includes(replacement(tag))) {
    throw new Error(file + ' did not receive the exact release tag pin.');
  }
  return pinned;
}

export function pinReleaseInstallers({ directory, tag }) {
  if (typeof tag !== 'string' || !SEMVER_TAG.test(tag)) {
    throw new TypeError('A v-prefixed semantic-version release tag is required.');
  }
  if (typeof directory !== 'string' || !directory.trim()) {
    throw new TypeError('A release asset directory is required.');
  }
  const root = path.resolve(directory);
  const rootInfo = lstatSync(root);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error('Release asset directory must be a real directory, not a symlink.');
  }

  const prepared = INSTALLERS.map((specification) => {
    const target = path.join(root, specification.file);
    const original = readInstaller(target);
    return {
      target,
      mode: original.mode,
      content: pinInstallerContent(original.content, {
        ...specification,
        tag,
      }),
    };
  });

  for (const item of prepared) {
    const temporary = path.join(root, '.' + path.basename(item.target) + '.' + process.pid + '.' + randomUUID() + '.tmp');
    try {
      writeFileSync(temporary, item.content, { mode: item.mode, flag: 'wx' });
      renameSync(temporary, item.target);
    } catch (cause) {
      try { unlinkSync(temporary); } catch { /* retain the original write error */ }
      throw cause;
    }
  }
  return prepared.map((item) => item.target);
}

function run() {
  const [directory, tag] = process.argv.slice(2);
  const files = pinReleaseInstallers({ directory, tag });
  process.stdout.write('Pinned release installers to ' + tag + ': ' + files.map((file) => path.basename(file)).join(', ') + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (cause) {
    process.stderr.write('Release installer pinning failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
