import {
  constants, closeSync, fstatSync, lstatSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const MAX_MATRIX_BYTES = 128 * 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROOT_KEYS = new Set(['schemaVersion', 'updatedAt', 'runtime', 'platforms', 'containers', 'distributions', 'releaseTooling']);
const PLATFORM_KEYS = new Set(['id', 'name', 'supportLevel', 'runner', 'architecture', 'installer', 'runtimeCiTested', 'notes']);
const REQUIRED_PLATFORMS = ['linux-x64', 'macos', 'windows-x64', 'debian-package'];
const CODE = String.fromCharCode(96);

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isRealDate(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isText(value, min = 3, max = 240) {
  return typeof value === 'string' && value.trim().length >= min && value.trim().length <= max
    && !/\b(?:TODO|TBD|placeholder|coming soon|lorem ipsum)\b/i.test(value);
}

function majorVersionsFromWorkflow(source) {
  if (typeof source !== 'string') return [];
  const match = source.match(/^\s*node:\s*\[([^\]]+)\]\s*$/m);
  if (!match) return [];
  return match[1].split(',').map((value) => Number(value.trim()));
}

function sameNumbers(left, right) {
  return Array.isArray(left) && left.length === right.length
    && left.every((value, index) => Number.isInteger(value) && value === right[index]);
}

function sameStrings(left, right) {
  return Array.isArray(left) && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

function markdownEscape(value) {
  return String(value).replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\s+/g, ' ').trim();
}
export function inspectCompatibilityMatrix(matrix, evidence = {}) {
  const errors = [];
  if (!isObject(matrix)) return ['Compatibility matrix must be a JSON object.'];
  for (const key of Object.keys(matrix)) {
    if (!ROOT_KEYS.has(key)) errors.push('Compatibility matrix has unsupported field ' + key + '.');
  }
  if (matrix.schemaVersion !== 1) errors.push('Compatibility matrix schemaVersion must be 1.');
  if (!isRealDate(matrix.updatedAt)) errors.push('Compatibility matrix updatedAt must be a real YYYY-MM-DD date.');

  const runtime = matrix.runtime;
  if (!isObject(runtime)) {
    errors.push('Compatibility matrix runtime section is required.');
  } else {
    if (runtime.packageEngine !== '>=22.14.0' || runtime.minimumNodeVersion !== '22.14.0') {
      errors.push('FORGE runtime minimum must remain Node.js 22.14.0 and match package.json.');
    }
    if (!sameNumbers(runtime.ciTestedMajors, [22, 24])) {
      errors.push('CI-tested Node.js majors must list exactly the actively tested 22 and 24 matrix.');
    }
    if (runtime.containerNodeMajor !== 24) {
      errors.push('The container runtime Node.js major must match the Node 24 image base.');
    }
    if (evidence.packageManifest && runtime.packageEngine !== evidence.packageManifest.engines?.node) {
      errors.push('Compatibility runtime range does not match package.json engines.node.');
    }
    if (runtime.minimumNodeVersion && typeof evidence.posixInstaller === 'string'
      && !evidence.posixInstaller.includes(runtime.minimumNodeVersion)) {
      errors.push('POSIX installer minimum Node.js version does not match the compatibility contract.');
    }
    const windowsMinimum = typeof evidence.windowsInstaller === 'string'
      ? evidence.windowsInstaller.match(/\$nodeVersion\s+-lt\s+\[version\]'([^']+)'/i)
      : null;
    if (runtime.minimumNodeVersion && typeof evidence.windowsInstaller === 'string'
      && (!windowsMinimum || windowsMinimum[1] !== runtime.minimumNodeVersion
        || !evidence.windowsInstaller.includes('FORGE requires Node.js ' + runtime.minimumNodeVersion + ' or later'))) {
      errors.push('Windows installer minimum Node.js version does not match the compatibility contract.');
    }
    if (typeof evidence.ciWorkflow === 'string'
      && !sameNumbers(majorVersionsFromWorkflow(evidence.ciWorkflow), runtime.ciTestedMajors || [])) {
      errors.push('CI Node.js matrix must match the documented tested runtime majors.');
    }
    if (typeof evidence.ciWorkflow === 'string' && !evidence.ciWorkflow.includes('runs-on: ubuntu-latest')) {
      errors.push('Runtime CI evidence must identify its Ubuntu runner.');
    }
  }

  if (!isObject(matrix.platforms)) {
    errors.push('Compatibility platforms section is required.');
  } else {
    for (const key of Object.keys(matrix.platforms)) {
      if (!REQUIRED_PLATFORMS.includes(key)) errors.push('Unsupported platform entry: ' + key + '.');
    }
    for (const key of REQUIRED_PLATFORMS) {
      const item = matrix.platforms[key];
      if (!isObject(item)) {
        errors.push('Compatibility platform ' + key + ' is missing.');
        continue;
      }
      for (const field of Object.keys(item)) {
        if (!PLATFORM_KEYS.has(field)) errors.push('Platform ' + key + ' has unsupported field ' + field + '.');
      }
      if (item.id !== key) errors.push('Platform ' + key + ' id must match its registry key.');
      if (!isText(item.name) || !isText(item.architecture) || !isText(item.installer)
        || !isText(item.notes, 12, 500)) {
        errors.push('Platform ' + key + ' must include meaningful name, architecture, installer and evidence notes.');
      }
      if (typeof item.runtimeCiTested !== 'boolean') {
        errors.push('Platform ' + key + ' runtimeCiTested must be a boolean.');
      }
    }
    const linux = matrix.platforms['linux-x64'];
    if (isObject(linux) && (linux.supportLevel !== 'ci-tested'
      || linux.runner !== 'ubuntu-latest' || linux.architecture !== 'x86_64'
      || linux.runtimeCiTested !== true)) {
      errors.push('Linux x86_64 must accurately report the Ubuntu Node CI runtime coverage.');
    }
    const mac = matrix.platforms.macos;
    if (isObject(mac) && (mac.supportLevel !== 'static-ci-verified'
      || mac.runner !== 'macos-latest' || mac.runtimeCiTested !== false)) {
      errors.push('macOS must report the macos-latest static validation job without claiming native runtime certification.');
    }
    if (typeof evidence.ciWorkflow === 'string'
      && (!evidence.ciWorkflow.includes('platform-static-contract:')
        || !evidence.ciWorkflow.includes('os: [ubuntu-latest, windows-latest, macos-latest]')
        || !evidence.ciWorkflow.includes('npm run check:docs && npm run check:website')
        || (evidence.ciWorkflow.match(/npm pack --ignore-scripts --dry-run/g) || []).length < 2)) {
      errors.push('Cross-platform static evidence must validate Linux, Windows and macOS package and website contracts.');
    }
    const windows = matrix.platforms['windows-x64'];
    if (isObject(windows) && (windows.supportLevel !== 'installer-syntax-verified'
      || windows.runner !== 'windows-latest' || windows.runtimeCiTested !== false)) {
      errors.push('Windows must distinguish PowerShell installer syntax validation from runtime smoke testing.');
    }
    if (typeof evidence.packagingWorkflow === 'string'
      && (!evidence.packagingWorkflow.includes('windows-installer-syntax:')
        || !evidence.packagingWorkflow.includes('runs-on: windows-latest')
        || !evidence.packagingWorkflow.includes('[System.Management.Automation.Language.Parser]::ParseFile'))) {
      errors.push('Windows compatibility evidence must remain the Windows PowerShell installer syntax job.');
    }
    const debian = matrix.platforms['debian-package'];
    if (isObject(debian) && (debian.supportLevel !== 'candidate-verified'
      || debian.architecture !== 'all' || debian.runtimeCiTested !== false)) {
      errors.push('Debian packages must be marked Architecture: all candidate validation, not a published distribution.');
    }
    if ((typeof evidence.debBuilder === 'string' && !evidence.debBuilder.includes('ARCH="all"'))
      || (typeof evidence.packagingWorkflow === 'string'
        && (!evidence.packagingWorkflow.includes('Build Debian package')
          || !evidence.packagingWorkflow.includes('Build signed APT metadata and verify signatures')))) {
      errors.push('Debian compatibility claims must match the Architecture: all package builder and signed candidate workflow.');
    }
    if (typeof evidence.installationGuide === 'string'
      && (!evidence.installationGuide.includes('Linux and macOS')
        || !evidence.installationGuide.includes('Windows PowerShell')
        || !evidence.installationGuide.includes('public APT repository is not active yet'))) {
      errors.push('Installation guide must distinguish Unix-like source install, Windows install and unpublished APT status.');
    }
  }

  if (!isObject(matrix.containers)) {
    errors.push('Container compatibility section is required.');
  } else {
    const container = matrix.containers;
    const expectedPlatforms = ['linux/amd64', 'linux/arm64'];
    if (container.nodeMajor !== 24 || container.baseImage !== 'node:24-alpine') {
      errors.push('Container runtime compatibility must match the Node 24 Alpine Dockerfile base.');
    }
    if (!sameStrings(container.platforms, expectedPlatforms)) {
      errors.push('OCI compatibility platforms must list exactly linux/amd64 and linux/arm64.');
    }
    if (typeof container.developmentChannelPublished !== 'boolean'
      || container.developmentChannelPublished !== true
      || container.stableTagsRequireReleaseGate !== true) {
      errors.push('Container release status must distinguish development image publication from gated stable tags.');
    }
    if (typeof evidence.dockerfile === 'string' && !evidence.dockerfile.includes('FROM node:24-alpine')) {
      errors.push('Dockerfile Node image base does not match the compatibility registry.');
    }
    if (typeof evidence.containerWorkflow === 'string'
      && (!evidence.containerWorkflow.includes('platforms: linux/amd64,linux/arm64')
        || !evidence.containerWorkflow.includes("github.ref == 'refs/heads/latest/development'")
        || !evidence.containerWorkflow.includes("vars.FORGE_RELEASE_ENABLED == 'true'"))) {
      errors.push('OCI workflow must match both registered architectures and the development/stable publication gates.');
    }
  }

  if (!isObject(matrix.distributions)) {
    errors.push('Distribution availability section is required.');
  } else {
    const distributions = matrix.distributions;
    if (distributions.npm !== 'configured-not-published') {
      errors.push('npm distribution must not be described as published before the approved first release.');
    }
    if (distributions.publicApt !== 'not-active') {
      errors.push('Public APT availability must remain not-active until a trusted repository is intentionally deployed.');
    }
    if (distributions.debianPackage !== 'signed-candidate-only') {
      errors.push('Debian distribution must be identified as signed review candidates only.');
    }
    if (distributions.oci !== 'development-images-published') {
      errors.push('OCI availability must distinguish development image publication from stable releases.');
    }
    if (typeof evidence.installationGuide === 'string'
      && (!evidence.installationGuide.includes('npm package is configured but has not been published')
        || !evidence.installationGuide.includes('public APT repository is not active yet'))) {
      errors.push('Distribution statuses must match the installation guide and current publication posture.');
    }
  }

  if (!isObject(matrix.releaseTooling)
    || matrix.releaseTooling.minimumTrustedPublishingNpm !== '11.5.1'
    || matrix.releaseTooling.minimumStagedPublishingNpm !== '11.15.0'
    || matrix.releaseTooling.ciPublisherNodeMajor !== 24) {
    errors.push('Release-tooling compatibility must document npm trusted publishing and staged-publishing minimums.');
  }
  if (typeof evidence.releaseGuide === 'string'
    && (!evidence.releaseGuide.includes('npm CLI 11.5.1+')
      || !evidence.releaseGuide.includes('npm CLI 11.15.0+')
      || !evidence.releaseGuide.includes('Node.js 24'))) {
    errors.push('Release-tooling requirements must stay aligned with the publishing workflow and release guide.');
  }
  return errors;
}

function renderPlatformRow(item) {
  return '| ' + item.name + ' | **' + item.supportLevel + '** | '
    + markdownEscape(item.architecture) + ' | '
    + (item.runner ? markdownEscape(item.runner) : 'Not currently tested in CI') + ' | '
    + (item.runtimeCiTested ? 'Yes' : 'No') + ' | '
    + markdownEscape(item.installer) + ' | ' + markdownEscape(item.notes) + ' |';
}

export function renderCompatibilityMatrix(matrix, evidence = {}) {
  const errors = inspectCompatibilityMatrix(matrix, evidence);
  if (errors.length) throw new Error('Compatibility matrix is invalid: ' + errors.join(' '));
  const platforms = REQUIRED_PLATFORMS.map((key) => matrix.platforms[key]);
  const lines = [
    '# Platform and runtime compatibility',
    '',
    '> Generated from ' + CODE + 'support/compatibility.json' + CODE + '. Edit the JSON contract, not this page.',
    '',
    '- Compatibility data last reviewed: ' + matrix.updatedAt,
    '- Minimum Node.js runtime: ' + CODE + matrix.runtime.minimumNodeVersion + CODE,
    '- Package engine requirement: ' + CODE + matrix.runtime.packageEngine + CODE,
    '- CI-tested Node.js majors: ' + matrix.runtime.ciTestedMajors.map((value) => CODE + value + CODE).join(', '),
    '',
    '## Runtime compatibility',
    '',
    'FORGE is a Node.js CLI. The supported package engine range is ' + CODE + matrix.runtime.packageEngine + CODE
      + '. CI explicitly tests Node.js ' + matrix.runtime.ciTestedMajors.join(' and Node.js ')
      + ' on ' + CODE + 'ubuntu-latest' + CODE + '. The container image uses Node.js '
      + matrix.runtime.containerNodeMajor + '.',
    '',
    'The minimum version is enforced by ' + CODE + 'package.json' + CODE
      + ' and both source installers. The CI-tested major versions are an explicit test matrix, not a claim that every Node patch release has been individually tested.',
    '',
    '## Operating systems and packages',
    '',
    '| Platform | Evidence level | Architecture | CI runner | Runtime tested | Installation or evidence | Notes |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const item of platforms) lines.push(renderPlatformRow(item));
  lines.push(
    '',
    '### Interpreting the evidence levels',
    '',
    '- **ci-tested** — the runtime and CLI quality suite runs on the listed CI runner and Node.js versions.',
    '- **static-ci-verified** — macOS CI validates source syntax, documentation, website assets, CLI entry points, package contents and POSIX installer syntax. It is not a native application or full runtime certification.',
    '- **installer-syntax-verified** — Windows CI parses the PowerShell installer; a full Windows install/runtime smoke test is not yet part of the matrix.',
    '- **candidate-verified** — the Debian package and signed local APT metadata are built and inspected in CI. This does not mean a public APT repository is available or that the package is installed on every Debian release.',
    '',
    '## OCI container compatibility',
    '',
    '- Base image: ' + CODE + matrix.containers.baseImage + CODE,
    '- Runtime Node.js major: ' + matrix.containers.nodeMajor,
    '- Published development-image architectures: ' + matrix.containers.platforms.map((value) => CODE + value + CODE).join(', '),
    '- Development channel image publication: ' + (matrix.containers.developmentChannelPublished ? 'enabled for ' + CODE + 'latest/development' + CODE : 'disabled'),
    '- Stable version-tag publication: ' + (matrix.containers.stableTagsRequireReleaseGate ? 'requires the explicit release gate' : 'not gated'),
    '',
    'Both registered OCI architectures are built by the multi-platform workflow. Stable version-tag publication remains separately gated; development image publication does not constitute a stable FORGE release.',
    '',
    '## Registry availability',
    '',
    '| Distribution | Current state |',
    '| --- | --- |',
    '| npm package | ' + matrix.distributions.npm + ' |',
    '| Debian package | ' + matrix.distributions.debianPackage + ' |',
    '| Public APT repository | ' + matrix.distributions.publicApt + ' |',
    '| OCI container | ' + matrix.distributions.oci + ' |',
    '',
    'The npm package is configured but not yet published. Signed Debian/APT outputs are review candidates only, and the public APT repository has not been activated. Development-channel OCI images are published independently of the gated stable release process.',
    '',
    '## Release tooling',
    '',
    '- Minimum npm version for trusted publishing: ' + CODE + matrix.releaseTooling.minimumTrustedPublishingNpm + CODE,
    '- Minimum npm version for staged publishing: ' + CODE + matrix.releaseTooling.minimumStagedPublishingNpm + CODE,
    '- Publisher workflow Node.js major: ' + matrix.releaseTooling.ciPublisherNodeMajor,
    '',
    'The publishing workflow installs the current npm CLI before staging. These values describe registry/publisher tooling, not a runtime dependency of the FORGE CLI.',
    '',
    '## Compatibility change control',
    '',
    'Update ' + CODE + 'support/compatibility.json' + CODE + ' whenever the minimum runtime, CI matrix, installer coverage, package format, container base or published architectures change. Run ' + CODE + 'npm run compatibility:matrix' + CODE + ' to preview, ' + CODE + 'npm run compatibility:matrix -- --write' + CODE + ' to regenerate, and ' + CODE + 'npm run check:compatibility' + CODE + ' to validate the contract and documentation drift. The normal ' + CODE + 'npm run check' + CODE + ' gate enforces the same evidence checks.',
    '',
  );
  return lines.join('\n');
}

function readRegularFile(file, maximumBytes, description) {
  const descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(file);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size > maximumBytes) {
      throw new Error(description + ' must be a regular non-symlink file under ' + maximumBytes + ' bytes.');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
      throw new Error(description + ' changed during reading.');
    }
    return bytes.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
}

function assertRealDirectory(directory) {
  const info = lstatSync(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('Compatibility registry and output paths must not contain symlinked directories.');
  }
}

function assertNoSymlinkAncestors(root, target) {
  let directory = path.dirname(target);
  while (directory !== root && directory.startsWith(root + path.sep)) {
    assertRealDirectory(directory);
    directory = path.dirname(directory);
  }
}

export function writeCompatibilityPage(file, content) {
  if (typeof file !== 'string' || !file.trim() || typeof content !== 'string' || !content.endsWith('\n')) {
    throw new TypeError('A destination path and newline-terminated compatibility page are required.');
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_OUTPUT_BYTES) {
    throw new Error('Generated compatibility page exceeds the 1 MiB limit.');
  }
  const target = path.resolve(file);
  const directory = path.dirname(target);
  const directoryInfo = lstatSync(directory);
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
    throw new Error('Compatibility page destination must be inside a real directory.');
  }
  const name = path.basename(target);
  if (!/^[A-Za-z0-9._-]{1,180}$/.test(name)) throw new Error('Compatibility page filename is unsafe.');
  let mode = 0o644;
  try {
    const existing = lstatSync(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error('Compatibility page destination must be a regular non-symlink file.');
    }
    mode = existing.mode & 0o777;
  } catch (cause) {
    if (cause.code !== 'ENOENT') throw cause;
  }
  const temporary = path.join(directory, '.' + name + '.' + process.pid + '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, content, { mode, flag: 'wx' });
    renameSync(temporary, target);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* preserve the original failure */ }
    throw cause;
  }
  return target;
}

export function checkCompatibilityPage(file, expected) {
  try {
    const current = readRegularFile(file, MAX_OUTPUT_BYTES, 'Generated compatibility page');
    if (current === expected) return { ok: true, errors: [] };
    const expectedLines = expected.split(/\r?\n/);
    const currentLines = current.split(/\r?\n/);
    let line = 0;
    while (line < expectedLines.length && line < currentLines.length
      && expectedLines[line] === currentLines[line]) line += 1;
    return {
      ok: false,
      errors: [
        'docs/COMPATIBILITY.md is stale at line ' + (line + 1)
          + '; expected ' + JSON.stringify(expectedLines[line] ?? '<end of file>')
          + ', found ' + JSON.stringify(currentLines[line] ?? '<end of file>')
          + '. Run npm run compatibility:matrix -- --write.',
      ],
    };
  } catch (cause) {
    return { ok: false, errors: ['Cannot verify generated compatibility page: ' + cause.message] };
  }
}

function parseArguments(argv) {
  const values = Object.create(null);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--check' || token === '--write') {
      if (values[token] !== undefined) throw new Error('Duplicate option: ' + token);
      values[token] = true;
      continue;
    }
    if (token === '--registry' || token === '--output') {
      if (values[token] !== undefined) throw new Error('Duplicate option: ' + token);
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(token + ' requires a path.');
      values[token] = value;
      index += 1;
      continue;
    }
    throw new Error('Unknown compatibility-matrix option: ' + token);
  }
  if (values['--check'] && values['--write']) throw new Error('--check and --write cannot be combined.');
  return values;
}

function resolveRepositoryPath(root, requested, fallback) {
  const target = path.resolve(root, requested || fallback);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Compatibility registry and output paths must stay inside the FORGE repository.');
  }
  assertNoSymlinkAncestors(root, target);
  return target;
}

function run() {
  const options = parseArguments(process.argv.slice(2));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const matrixPath = resolveRepositoryPath(root, options['--registry'], 'support/compatibility.json');
  const outputPath = resolveRepositoryPath(root, options['--output'], 'docs/COMPATIBILITY.md');
  const matrix = JSON.parse(readRegularFile(matrixPath, MAX_MATRIX_BYTES, 'Compatibility matrix'));
  const evidence = {
    packageManifest: JSON.parse(readRegularFile(path.join(root, 'package.json'), 1024 * 1024, 'package.json')),
    ciWorkflow: readRegularFile(path.join(root, '.github/workflows/ci.yml'), 1024 * 1024, 'CI workflow'),
    packagingWorkflow: readRegularFile(path.join(root, '.github/workflows/packaging-validation.yml'), 1024 * 1024, 'Packaging workflow'),
    dockerfile: readRegularFile(path.join(root, 'Dockerfile'), 1024 * 1024, 'Dockerfile'),
    containerWorkflow: readRegularFile(path.join(root, '.github/workflows/container-publish.yml'), 1024 * 1024, 'Container workflow'),
    posixInstaller: readRegularFile(path.join(root, 'scripts/install.sh'), 256 * 1024, 'POSIX installer'),
    windowsInstaller: readRegularFile(path.join(root, 'scripts/install.ps1'), 256 * 1024, 'Windows installer'),
    debBuilder: readRegularFile(path.join(root, 'scripts/build-deb.sh'), 256 * 1024, 'Debian package builder'),
    installationGuide: readRegularFile(path.join(root, 'docs/INSTALLATION.md'), 1024 * 1024, 'Installation guide'),
    releaseGuide: readRegularFile(path.join(root, 'docs/RELEASES.md'), 2 * 1024 * 1024, 'Release guide'),
  };
  const errors = inspectCompatibilityMatrix(matrix, evidence);
  if (errors.length) throw new Error(errors.join(' '));
  const generated = renderCompatibilityMatrix(matrix, evidence);
  if (options['--check']) {
    const report = checkCompatibilityPage(outputPath, generated);
    if (!report.ok) {
      process.stderr.write(report.errors.join('\n') + '\n');
      process.exitCode = 1;
      return;
    }
    process.stdout.write('Compatibility matrix is current: ' + REQUIRED_PLATFORMS.length + ' platform entries.\n');
    return;
  }
  if (options['--write']) {
    writeCompatibilityPage(outputPath, generated);
    process.stdout.write('Generated docs/COMPATIBILITY.md from validated compatibility evidence.\n');
    return;
  }
  process.stdout.write(generated);
  process.stderr.write('Preview only: no files were modified. Use --write after review.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write('Compatibility matrix check failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
