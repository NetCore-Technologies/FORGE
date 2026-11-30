const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
const SAFE_ARTIFACT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;

function validateArtifactNames(names, version) {
  if (!Array.isArray(names) || names.length < 1 || names.length > 100) {
    throw new TypeError('artifactNames must contain between 1 and 100 filenames.');
  }
  if (names.some((name) => typeof name !== 'string' || !SAFE_ARTIFACT.test(name))) {
    throw new TypeError('Release artifact names must be safe relative filenames.');
  }
  if (new Set(names).size !== names.length) throw new TypeError('Release artifact names must be unique.');
  const archives = names.filter((name) => name.endsWith('.tgz'));
  const sboms = names.filter((name) => name.endsWith('.spdx.json'));
  if (archives.length !== 1 || archives[0] !== 'netcore-technologies-forge-' + version + '.tgz'
    && !archives[0]?.endsWith('-' + version + '.tgz')) {
    throw new Error('Smoke planning requires exactly one version-matched npm package archive.');
  }
  if (sboms.length !== 1 || !names.includes('SHA256SUMS')) {
    throw new Error('Smoke planning requires one SPDX SBOM and SHA256SUMS.');
  }
  const signatures = [archives[0] + '.asc', sboms[0] + '.asc', 'SHA256SUMS.asc'];
  if (signatures.some((name) => !names.includes(name))) {
    throw new Error('Smoke planning requires all three detached artifact signatures.');
  }
  return { archive: archives[0], sbom: sboms[0], signatures };
}

function step(id, title, command, args, expected, {
  required = true,
  category = 'artifact',
  environment,
} = {}) {
  return {
    id, title, command, args, expected, required, category,
    ...(environment ? { environment } : {}),
  };
}

export function createPostReleaseSmokePlan({
  manifest,
  repository,
  tag,
  artifactNames,
  aptEnabled = false,
  containerImage = 'ghcr.io/netcore-technologies/forge',
} = {}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new TypeError('A valid package manifest is required.');
  }
  if (manifest.name !== '@netcore-technologies/forge' || typeof manifest.version !== 'string'
    || !VERSION.test(manifest.version) || manifest.bin?.forge !== './bin/forge.js') {
    throw new Error('Smoke plan requires the versioned FORGE release manifest and CLI entry point.');
  }
  if (typeof repository !== 'string' || !REPOSITORY.test(repository)) {
    throw new TypeError('repository must use owner/repository syntax.');
  }
  const expectedTag = 'v' + manifest.version;
  if (tag !== expectedTag) throw new Error('Release tag must match package.json version ' + expectedTag + '.');
  if (typeof aptEnabled !== 'boolean') throw new TypeError('aptEnabled must be a boolean.');
  if (typeof containerImage !== 'string' || !/^ghcr\.io\/[a-z0-9][a-z0-9._/-]{0,200}$/.test(containerImage)) {
    throw new TypeError('containerImage must be a safe GHCR image path.');
  }
  const artifacts = validateArtifactNames(artifactNames, manifest.version);
  const tagRef = 'refs/tags/' + expectedTag;
  const workflow = '.github/workflows/release-assets.yml';
  const packageSpec = manifest.name + '@' + manifest.version;
  const steps = [
    step('artifact-integrity', 'Verify archive, SPDX SBOM, checksums and detached signatures',
      'node', ['scripts/verify-release-artifacts.js', '<download-directory>'],
      'All expected files and SHA-256 digests match; GPG signatures use the pinned release fingerprint.',
      { environment: {
        FORGE_RELEASE_SIGNING_FINGERPRINT: '<pinned-full-fingerprint>',
        FORGE_REQUIRE_ARTIFACT_SIGNATURES: 'true',
      } }),
    step('artifact-provenance', 'Verify GitHub SLSA provenance for every downloaded release subject',
      'node', ['scripts/verify-build-provenance.js', '<download-directory>'],
      'Every file has a verified SLSA v1 attestation from ' + repository + '/' + workflow + ' at ' + tagRef + '.',
      { environment: {
        GITHUB_REPOSITORY: repository,
        GITHUB_REF: tagRef,
        FORGE_PROVENANCE_SIGNER_WORKFLOW: workflow,
      } }),
    step('registry-metadata', 'Confirm the exact npm version is available',
      'npm', ['view', packageSpec, 'version', 'dist.tarball', 'dist.integrity', '--json'],
      'Registry metadata reports the expected version and a valid integrity digest.'),
    step('isolated-install', 'Install the published package in a clean temporary directory',
      'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', '<temporary-directory>', packageSpec],
      'The published tarball installs without running lifecycle scripts.'),
    step('cli-version', 'Verify the installed CLI reports the exact release version',
      'node', ['<temporary-directory>/node_modules/@netcore-technologies/forge/bin/forge.js', '--version'],
      manifest.version),
    step('cli-help', 'Verify command help loads from the published package',
      'node', ['<temporary-directory>/node_modules/@netcore-technologies/forge/bin/forge.js', '--help'],
      'Help includes core verification, engine, security and release commands.'),
    step('cli-doctor', 'Run a non-mutating runtime diagnostic',
      'node', ['<temporary-directory>/node_modules/@netcore-technologies/forge/bin/forge.js', 'doctor', '--json'],
      'The diagnostic returns valid JSON and identifies the installed Node.js runtime.'),
    step('control-center', 'Start the loopback Control Center and verify its unauthenticated health surface',
      'node', ['<temporary-directory>/node_modules/@netcore-technologies/forge/bin/forge.js', 'gui', '--port', '0'],
      'The server binds to 127.0.0.1 and serves the login/setup page without exposing a remote listener.'),
    step('container-signature', 'Verify the published immutable multi-architecture container digest',
      'node', ['scripts/verify-container-manifest.js', '<release-image>@<sha256-digest>'],
      'The signed image digest exposes every required OS/architecture platform.'),
  ];
  if (aptEnabled) {
    steps.push(step('apt-metadata', 'Verify the signed APT repository publishes active key pins',
      'node', ['scripts/check-apt-status.js', '--expect-active'],
      'The repository key fingerprint, SHA-256 pin and signed Release metadata are active.',
      { category: 'distribution' }));
  } else {
    steps.push(step('apt-metadata', 'Confirm APT remains intentionally disabled',
      'node', ['scripts/check-apt-status.js', '--expect-disabled'],
      'The public APT endpoint does not advertise an active repository.',
      { required: false, category: 'distribution' }));
  }
  return {
    schemaVersion: 1,
    planId: 'forge-release-smoke-' + manifest.version,
    repository,
    version: manifest.version,
    tag,
    sourceRef: tagRef,
    artifacts,
    mode: 'plan-only',
    executed: false,
    publishPerformed: false,
    aptEnabled,
    generatedAt: new Date().toISOString(),
    totalSteps: steps.length,
    requiredSteps: steps.filter((item) => item.required).length,
    steps,
    nextAction: 'Review this plan, download the release assets, prepare a disposable test runner and execute each required check in order. Do not use production credentials for smoke tests.',
  };
}
