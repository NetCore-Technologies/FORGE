import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REQUIRED_ASSETS = Object.freeze([
  'index.html',
  'assets/dashboard.css',
  'assets/dashboard.js',
  'assets/forge-mark.svg',
]);
const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

function assertRealDirectory(directory, label) {
  const info = lstatSync(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(label + ' must be a real directory.');
  }
}

function pathExists(target) {
  try {
    lstatSync(target);
    return true;
  } catch (cause) {
    if (cause?.code === 'ENOENT') return false;
    throw cause;
  }
}

function collectSourceFiles(directory, root = directory) {
  const files = [];
  const entries = readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    const info = lstatSync(absolute);
    if (info.isSymbolicLink()) {
      throw new Error('GUI source may not contain symbolic links: ' + path.relative(root, absolute));
    }
    if (info.isDirectory()) {
      files.push(...collectSourceFiles(absolute, root));
      continue;
    }
    if (!info.isFile()) {
      throw new Error('GUI source contains an unsupported filesystem entry: ' + path.relative(root, absolute));
    }
    if (info.size > MAX_ASSET_BYTES) {
      throw new Error('GUI asset exceeds the 20 MiB per-file build limit: ' + path.relative(root, absolute));
    }
    files.push({
      absolute,
      path: path.relative(root, absolute).split(path.sep).join('/'),
    });
  }
  return files;
}

export function buildGui({ projectRoot = process.cwd() } = {}) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
    throw new TypeError('projectRoot must be a non-empty path.');
  }
  const root = path.resolve(projectRoot);
  const sourceRoot = path.join(root, 'ui');
  const outputRoot = path.join(root, 'build');
  const destination = path.join(outputRoot, 'ui');

  assertRealDirectory(sourceRoot, 'GUI source directory');
  if (!pathExists(outputRoot)) mkdirSync(outputRoot, { recursive: true, mode: 0o755 });
  assertRealDirectory(outputRoot, 'Build output directory');

  const files = collectSourceFiles(sourceRoot).filter((file) => file.path !== 'dev.js');
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const required of REQUIRED_ASSETS) {
    if (!byPath.has(required)) throw new Error('Required GUI asset is missing: ' + required);
  }

  const html = readFileSync(byPath.get('index.html').absolute, 'utf8');
  for (const asset of REQUIRED_ASSETS.slice(1)) {
    if (!html.includes('/' + asset)) {
      throw new Error('GUI index.html does not reference required asset /' + asset + '.');
    }
  }

  const manifestFiles = [];
  let totalBytes = 0;
  const stage = mkdtempSync(path.join(outputRoot, '.ui-build-'));
  const backup = path.join(outputRoot, '.ui-backup-' + randomUUID());
  let previousBuildMoved = false;
  let stageInstalled = false;
  try {
    for (const file of files) {
      const content = readFileSync(file.absolute);
      totalBytes += content.length;
      if (totalBytes > MAX_TOTAL_BYTES) {
        throw new Error('GUI assets exceed the 50 MiB total build limit.');
      }
      const output = path.join(stage, ...file.path.split('/'));
      mkdirSync(path.dirname(output), { recursive: true, mode: 0o755 });
      writeFileSync(output, content, { mode: 0o644, flag: 'wx' });
      manifestFiles.push({
        path: file.path,
        bytes: content.length,
        sha256: createHash('sha256').update(content).digest('hex'),
      });
    }

    const manifest = {
      schemaVersion: 1,
      sourceDirectory: 'ui',
      files: manifestFiles,
    };
    writeFileSync(
      path.join(stage, 'asset-manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      { mode: 0o644, flag: 'wx' },
    );

    if (pathExists(destination)) {
      assertRealDirectory(destination, 'Existing production GUI directory');
      renameSync(destination, backup);
      previousBuildMoved = true;
    }
    renameSync(stage, destination);
    stageInstalled = true;
    if (previousBuildMoved) {
      rmSync(backup, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
      previousBuildMoved = false;
    }
    return manifest;
  } catch (cause) {
    if (!stageInstalled && pathExists(stage)) {
      rmSync(stage, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    }
    if (previousBuildMoved && !stageInstalled && !pathExists(destination)) {
      renameSync(backup, destination);
    }
    throw cause;
  }
}

function run() {
  try {
    const manifest = buildGui();
    const bytes = manifest.files.reduce((total, file) => total + file.bytes, 0);
    process.stdout.write(
      'FORGE GUI build: ' + manifest.files.length + ' asset(s) · '
      + bytes + ' bytes · build/ui/asset-manifest.json\n',
    );
  } catch (cause) {
    process.stderr.write('FORGE GUI build failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
