import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { inspectNpmLockfileIntegrity } from '../src/lockfile-integrity.js';

const PACKAGE_NAME = '@netcore-technologies/forge';
const REQUIRED_FILES = [
  'package.json', 'README.md', 'docs/LICENSE', 'bin/forge.js', 'src/cli.js', 'src/gui.js',
  'src/verify.js', 'src/lockfile-integrity.js', 'src/policy.js', 'src/replay.js', 'src/evidence.js', 'docs/CHANGELOG.md',
  'src/gui/index.html', 'src/gui/dashboard.js', 'src/gui/dashboard.css',
  'build/ui/asset-manifest.json', 'build/ui/index.html',
  'build/ui/assets/dashboard.css', 'build/ui/assets/dashboard.js', 'build/ui/assets/forge-mark.svg',
];
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const FORBIDDEN_PATH = /(?:^|\/)(?:\.forge|\.github|tests?|e2e|coverage|build(?!\/ui(?:\/|$))|dist|node_modules)(?:\/|$)|(?:^|\/)\.env(?:\.|$)|(?:^|\/)\.npmrc$|\.(?:pem|key|p12|pfx)$/i;

export function inspectReleaseMetadata({ manifest, lockfile, candidateVersion = '', releaseTag = '' }) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') return ['package.json is missing or invalid.'];
  if (!lockfile || typeof lockfile !== 'object') return ['package-lock.json is missing or invalid.'];
  if (manifest.name !== PACKAGE_NAME) errors.push('Package name must remain ' + PACKAGE_NAME + '.');
  if (typeof manifest.version !== 'string' || !VERSION_PATTERN.test(manifest.version)) errors.push('package.json version must be a valid semantic version.');
  if (lockfile.name !== manifest.name) errors.push('package-lock.json package name does not match package.json.');
  if (lockfile.version !== manifest.version) errors.push('package-lock.json version does not match package.json.');
  if (!Number.isSafeInteger(lockfile.lockfileVersion) || lockfile.lockfileVersion < 3) errors.push('package-lock.json must use lockfileVersion 3 or later.');
  errors.push(...inspectNpmLockfileIntegrity({ manifest, lockfile }).errors);
  if (manifest.engines?.node !== '>=22.14.0') errors.push('The supported Node.js engine range must be declared as >=22.14.0.');
  if (manifest.publishConfig?.access !== 'public') errors.push('The npm package must explicitly declare public access.');
  if (manifest.bin?.forge !== './bin/forge.js') errors.push('The forge executable must resolve to ./bin/forge.js.');
  const declaredFiles = new Set(Array.isArray(manifest.files) ? manifest.files : []);
  if (declaredFiles.has('ui/')) {
    errors.push('The npm package must ship the verified production GUI in build/ui/, not the raw ui/ source tree.');
  }
  if (declaredFiles.has('dist/')) {
    errors.push('The npm package must not include dist/ because that directory is reserved for release artifacts.');
  }
  for (const item of ['bin/', 'src/', 'build/', 'README.md', 'docs/LICENSE', 'docs/CHANGELOG.md']) {
    if (!declaredFiles.has(item)) errors.push('The npm files allowlist must include ' + item + '.');
  }
  if (typeof manifest.scripts?.prepack !== 'string' || !manifest.scripts.prepack.includes('npm run check')) {
    errors.push('The prepack lifecycle must run the full npm quality check.');
  }
  if (candidateVersion) {
    if (!VERSION_PATTERN.test(candidateVersion)) errors.push('The requested candidate version is not valid semantic versioning.');
    else if (candidateVersion !== manifest.version) errors.push('The requested candidate version does not match package.json.');
  }
  if (releaseTag) {
    const versionFromTag = releaseTag.startsWith('v') ? releaseTag.slice(1) : releaseTag;
    if (!VERSION_PATTERN.test(versionFromTag)) errors.push('The release tag is not a valid v-prefixed semantic version.');
    else if (versionFromTag !== manifest.version) errors.push('The release tag does not match package.json.');
  }
  return errors;
}

export function inspectReleaseNotes(changelog, version) {
  const errors = [];
  if (typeof changelog !== 'string' || !changelog.trim()) return ['CHANGELOG.md is missing or empty.'];
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) return ['A valid package version is required to inspect release notes.'];
  const expectedHeading = '## [' + version + ']';
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === expectedHeading || line.trim().startsWith(expectedHeading + ' '));
  if (start === -1) return ['CHANGELOG.md must contain a version-matched ' + expectedHeading + ' entry.'];
  const end = lines.findIndex((line, index) => index > start && /^## \[[^\]]+\]/.test(line.trim()));
  const entry = lines.slice(start + 1, end === -1 ? lines.length : end);
  const sections = [];
  let activeSection = null;
  for (const line of entry) {
    const heading = line.match(/^### (.+)$/);
    if (heading) {
      activeSection = { title: heading[1], bullets: [] };
      sections.push(activeSection);
      continue;
    }
    if (activeSection && /^-\s+\S/.test(line)) activeSection.bullets.push(line.slice(1).trim());
  }
  const populatedSections = sections.filter((section) => section.bullets.length > 0);
  const bulletCount = populatedSections.reduce((total, section) => total + section.bullets.length, 0);
  if (populatedSections.length < 2 || bulletCount < 3) {
    errors.push('The ' + version + ' release notes must contain at least two populated sections and three substantive bullet points.');
  }
  if (/\b(?:TODO|TBD|placeholder|coming soon)\b/i.test(entry.join('\n'))) {
    errors.push('The ' + version + ' release notes contain unfinished placeholder text.');
  }
  for (const section of sections) {
    if (!section.bullets.length) errors.push('The release notes section "' + section.title + '" must contain at least one bullet point.');
  }
  return errors;
}

export function inspectPackageFiles(files) {
  const errors = [];
  if (!Array.isArray(files) || files.length === 0) return ['npm pack did not return a package file list.'];
  if (files.length > 250) errors.push('Package contains ' + files.length + ' entries; the safety limit is 250.');
  const paths = new Set();
  for (const entry of files) {
    const name = entry && typeof entry.path === 'string' ? entry.path : '';
    if (!name) {
      errors.push('Package contains an entry without a relative path.');
      continue;
    }
    if (name.startsWith('/') || name.includes('\\') || name.split('/').some((part) => part === '..' || part === '.')) {
      errors.push('Package contains an unsafe path: ' + name + '.');
      continue;
    }
    if (FORBIDDEN_PATH.test(name)) errors.push('Package contains a forbidden development or secret path: ' + name + '.');
    if (paths.has(name)) errors.push('Package contains a duplicate path: ' + name + '.');
    paths.add(name);
  }
  for (const name of REQUIRED_FILES) {
    if (!paths.has(name)) errors.push('Package is missing required runtime file: ' + name + '.');
  }
  return errors;
}

const PACKAGE_BUDGET = Object.freeze({
  maxFiles: 250,
  maxPackedBytes: 10 * 1024 * 1024,
  maxUnpackedBytes: 30 * 1024 * 1024,
  maxFileBytes: 5 * 1024 * 1024,
});

export function inspectPackageBudget(packlist, limits = PACKAGE_BUDGET) {
  const errors = [];
  if (!packlist || typeof packlist !== 'object' || !Array.isArray(packlist.files)) {
    return ['Package budget cannot be evaluated without npm pack metadata and a files array.'];
  }
  const validLimit = (key) => Number.isSafeInteger(limits?.[key]) && limits[key] > 0;
  for (const key of ['maxFiles', 'maxPackedBytes', 'maxUnpackedBytes', 'maxFileBytes']) {
    if (!validLimit(key)) errors.push('Package budget limit ' + key + ' must be a positive safe integer.');
  }
  if (errors.length) return errors;
  if (packlist.files.length > limits.maxFiles) {
    errors.push('Package contains ' + packlist.files.length + ' files; budget is ' + limits.maxFiles + '.');
  }
  const measurements = [
    ['size', limits.maxPackedBytes, 'packed'],
    ['unpackedSize', limits.maxUnpackedBytes, 'unpacked'],
  ];
  for (const [key, maximum, label] of measurements) {
    if (!Number.isSafeInteger(packlist[key]) || packlist[key] <= 0) {
      errors.push('npm pack did not report a valid ' + label + ' package size.');
    } else if (packlist[key] > maximum) {
      errors.push('Package ' + label + ' size ' + packlist[key] + ' bytes exceeds the ' + maximum + '-byte budget.');
    }
  }
  let measuredUnpacked = 0;
  for (const file of packlist.files) {
    if (!file || typeof file.path !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0) {
      errors.push('Package file entry must include a relative path and non-negative integer size.');
      continue;
    }
    if (file.size > limits.maxFileBytes) {
      errors.push('Package file ' + file.path + ' is ' + file.size + ' bytes; per-file budget is ' + limits.maxFileBytes + '.');
    }
    measuredUnpacked += file.size;
    if (!Number.isSafeInteger(measuredUnpacked)) {
      errors.push('Package file sizes exceed the safe integer range.');
      break;
    }
  }
  if (Number.isSafeInteger(packlist.unpackedSize) && measuredUnpacked !== packlist.unpackedSize) {
    errors.push('npm unpackedSize does not match the sum of the package file sizes.');
  }
  return errors;
}

export function inspectReleaseWorkflowGuards({ npmPublish, releaseAssets, containerPublish }) {
  const errors = [];
  const specifications = [
    { name: 'npm publishing', source: npmPublish, job: 'publish', disabledJob: 'release-disabled', publishLine: 'run: npm stage publish ./dist/*.tgz --access public --tag "${{ steps.verify-tag.outputs.npm_tag }}" --provenance' },
    { name: 'GitHub Release creation', source: releaseAssets, job: 'release', disabledJob: 'release-disabled', publishLine: 'uses: softprops/action-gh-release@8a0cd651e5b2365bd640854a3fa5dfc70e4875f3' },
  ];
  for (const specification of specifications) {
    if (!specification.source.includes('uses: NetCore-Technologies/FORGE/.github/workflows/ci.yml@d2ddd83cdef57cc07620d4fbfe03d104709266bb')) {
      errors.push(specification.name + ' must call the pinned, repaired release CI workflow so tag retries do not load stale reusable workflow code.');
    }
    if (typeof specification.source !== 'string' || !specification.source.trim()) {
      errors.push(specification.name + ' workflow is missing.');
      continue;
    }
    if (!specification.source.includes('path: .forge-release-tools')
      || !specification.source.includes('ref: main')) {
      errors.push(specification.name + ' must use current trusted release tooling from main for retries of older signed tags.');
    }
    const lines = specification.source.split(/\r?\n/);
    const jobBlock = (jobName) => {
      const start = lines.findIndex((line) => line === '  ' + jobName + ':');
      if (start === -1) return '';
      let end = lines.length;
      for (let index = start + 1; index < lines.length; index += 1) {
        if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[index])) { end = index; break; }
      }
      return lines.slice(start, end).join('\n');
    };
    const publishing = jobBlock(specification.job);
    const disabled = jobBlock(specification.disabledJob);
    const expectedGate = "if: ${{ vars.FORGE_RELEASE_ENABLED == 'true' }}";
    const expectedDisabledGate = "if: ${{ vars.FORGE_RELEASE_ENABLED != 'true' }}";
    if (!publishing.split('\n').some((line) => line === '    ' + expectedGate)) {
      errors.push(specification.name + ' must be gated at job level by FORGE_RELEASE_ENABLED == true.');
    }
    if (!disabled.split('\n').some((line) => line === '    ' + expectedDisabledGate)) {
      errors.push(specification.name + ' must provide a visible disabled-by-default job.');
    }
    if (specification.name === 'GitHub Release creation' && !publishing.includes('dist/*.asc')) {
      errors.push('GitHub Release assets must include the detached .asc signature files.');
    }
    if (specification.name === 'GitHub Release creation'
      && !publishing.includes('node scripts/pin-release-installers.js release-assets "$FORGE_RELEASE_TAG"')) {
      errors.push('GitHub Release installers must default to the exact verified release tag.');
    }
    if (!publishing.includes(specification.publishLine)) {
      errors.push(specification.name + ' job is missing its expected publishing action.');
    }
    if (specification.name === 'GitHub Release creation' && !publishing.includes('overwrite_files: false')) {
      errors.push('GitHub Release retries must preserve already-published same-name assets instead of overwriting them.');
    }
    if (!publishing.includes('path: .forge-release-tools') || !publishing.includes('ref: main')) {
      errors.push(specification.name + ' must load current trusted release tools from main while building the selected tag source.');
    }
    if (!publishing.includes('fetch-depth: 0') || !publishing.includes('git fetch --tags origin')) {
      errors.push(specification.name + ' must fetch complete history and all tags for version precedence checks.');
    }
    if (!publishing.includes('FORGE_RELEASE_BASE_REF: refs/remotes/origin/main')
      || !publishing.includes('git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main')) {
      errors.push(specification.name + ' must fetch main and pin it as the release ancestry base.');
    }
    if (!publishing.includes('node .forge-release-tools/scripts/verify-release-tag.js "$FORGE_RELEASE_TAG"')) {
      errors.push(specification.name + ' must verify an annotated signed release tag before publishing.');
    }
    if (!publishing.includes('id: verify-tag')) {
      errors.push(specification.name + ' must expose verified release-channel outputs before publishing.');
    }
    if (specification.name === 'npm publishing'
      && !publishing.includes('steps.verify-tag.outputs.npm_tag')) {
      errors.push('npm publishing must use the verified channel-specific dist-tag.');
    }
    if (specification.name === 'GitHub Release creation'
      && (!publishing.includes("steps.verify-tag.outputs.github_prerelease == 'true'")
        || !publishing.includes("steps.verify-tag.outputs.github_prerelease != 'true'"))) {
      errors.push('GitHub Release creation must classify prereleases and prevent them from becoming latest.');
    }
    if (!publishing.includes('node scripts/sign-release-artifacts.js dist')
      && !publishing.includes('npm run sign:artifacts -- dist')) {
      errors.push(specification.name + ' must create detached ASCII-armored signatures for the release artifacts.');
    }
    if (!publishing.includes('FORGE_RELEASE_SIGNING_PRIVATE_KEY')
      || !publishing.includes('FORGE_RELEASE_SIGNING_PASSPHRASE')) {
      errors.push(specification.name + ' must use the protected private-key and passphrase secrets.');
    }
    if (!publishing.includes('FORGE_REQUIRE_ARTIFACT_SIGNATURES=true')) {
      errors.push(specification.name + ' must verify all detached artifact signatures before publishing.');
    }
    const expectedSignerWorkflow = specification.name === 'npm publishing'
      ? 'FORGE_PROVENANCE_SIGNER_WORKFLOW: .github/workflows/npm-publish.yml'
      : 'FORGE_PROVENANCE_SIGNER_WORKFLOW: .github/workflows/release-assets.yml';
    if (!publishing.includes('attest-build-provenance@977bb373ede98d70efdf65b84cb5f73e068dcc2a')
      || !publishing.includes('verify:provenance -- dist')
      || !publishing.includes(expectedSignerWorkflow)) {
      errors.push(specification.name + ' must create and verify SLSA build provenance using its exact workflow identity before publishing.');
    }
    if (!publishing.includes('vars.FORGE_RELEASE_SIGNING_PUBLIC_KEY')
      || !publishing.includes('vars.FORGE_RELEASE_SIGNING_FINGERPRINT')) {
      errors.push(specification.name + ' must import the configured release public key and pin its fingerprint.');
    }
    if (!specification.source.includes("- 'v*.*.*'")) {
      errors.push(specification.name + ' must be restricted to semantic-version tags.');
    }
  }
  if (typeof containerPublish !== 'string' || !containerPublish.trim()) {
    errors.push('Container publishing workflow is missing.');
  } else {
    const publishJob = containerPublish.split(/\r?\n/);
    const start = publishJob.findIndex((line) => line === '  publish:');
    const end = publishJob.findIndex((line, index) => index > start && /^  [A-Za-z0-9_-]+:\\s*$/.test(line));
    const job = publishJob.slice(start, end === -1 ? publishJob.length : end).join('\n');
    if (!job.includes("if: github.ref == 'refs/heads/latest/development' || (github.ref_type == 'tag' && vars.FORGE_RELEASE_ENABLED == 'true')")) {
      errors.push('Versioned container publishing must be disabled unless the explicit release switch is true.');
    }
    if (!job.includes('id: verify-tag') || !job.includes('steps.verify-tag.outputs.container_tag')) {
      errors.push('Container publishing must use the verified release channel for prerelease image aliases.');
    }
    if (!job.includes('fetch-depth: 0') || !job.includes('git fetch --tags origin')) {
      errors.push('Container publishing must fetch complete history and all tags for version precedence checks.');
    }
    if (!job.includes('FORGE_RELEASE_BASE_REF: refs/remotes/origin/main')
      || !job.includes('git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main')
      || !job.includes('node .forge-release-tools/scripts/verify-release-tag.js "$FORGE_RELEASE_TAG"')
      || !job.includes('path: .forge-release-tools')
      || !job.includes('ref: main')
      || !job.includes('vars.FORGE_RELEASE_SIGNING_PUBLIC_KEY')
      || !job.includes('vars.FORGE_RELEASE_SIGNING_FINGERPRINT')) {
      errors.push('Versioned container publishing must verify the annotated signed tag against the pinned release key.');
    }
    if (!containerPublish.includes("tags: ['v*']") && !containerPublish.includes("- 'v*'")) errors.push('Container publishing must restrict versioned images to tag refs.');
  }
  if (typeof npmPublish === 'string' && (!npmPublish.includes('id-token: write') || !npmPublish.includes('name: npm'))) {
    errors.push('npm publishing must use the protected npm environment and OIDC trusted publishing.');
  }
  if (typeof releaseAssets !== 'string' || !releaseAssets.trim()) {
    errors.push('GitHub Release workflow is missing.');
  } else {
    const scopedReleaseJob = /  release:[\s\S]*?permissions:\r?\n      contents: write\r?\n      id-token: write\r?\n      attestations: write/.test(releaseAssets);
    const releaseJobStart = releaseAssets.indexOf('  release:');
    const releaseJob = releaseJobStart >= 0 ? releaseAssets.slice(releaseJobStart) : '';
    if (!scopedReleaseJob
      || !releaseJob.includes('uses: actions/attest-build-provenance@977bb373ede98d70efdf65b84cb5f73e068dcc2a')
      || !releaseJob.includes("subject-path: 'dist/*'")) {
      errors.push('GitHub release assets must be independently verified and receive scoped provenance attestations.');
    }
  }
  return errors;
}
export function inspectContainerDigestPromotion({ workflow, script } = {}) {
  const errors = [];
  const publish = extractNamedJob(workflow, 'publish');
  if (!publish) return ['OCI digest promotion workflow is missing its publish job.'];
  const stepBlock = (source, name) => {
    const lines = source.split(/\r?\n/);
    const start = lines.findIndex((line) => line === '      - name: ' + name);
    if (start < 0) return '';
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      if (/^      - /.test(lines[index])) { end = index; break; }
    }
    return lines.slice(start, end).join('\n');
  };
  const metadata = stepBlock(publish, 'Generate image metadata');
  const build = stepBlock(publish, 'Build, attest and publish');
  const manifestVerification = stepBlock(publish, 'Verify multi-platform manifest');
  const signing = stepBlock(publish, 'Sign immutable OCI digest with GitHub Actions OIDC');
  const signatureVerification = stepBlock(publish, 'Verify signature against the exact workflow identity');
  const promotion = stepBlock(publish, 'Promote immutable build digest to verified release tags');
  const buildIndex = publish.indexOf('      - name: Build, attest and publish');
  const manifestIndex = publish.indexOf('      - name: Verify multi-platform manifest');
  const signingIndex = publish.indexOf('      - name: Sign immutable OCI digest with GitHub Actions OIDC');
  const verificationIndex = publish.indexOf('      - name: Verify signature against the exact workflow identity');
  const promotionIndex = publish.indexOf('      - name: Promote immutable build digest to verified release tags');
  const dollar = String.fromCharCode(36);
  const directChannelTag = 'type=raw,value=' + dollar + '{{ steps.verify-tag.outputs.container_tag }}';
  const digestOutput = 'FORGE_CONTAINER_DIGEST: ' + dollar + '{{ steps.build.outputs.digest }}';
  const releaseOutput = 'FORGE_CONTAINER_RELEASE_TAG: ' + dollar + '{{ github.ref_name }}';
  const channelOutput = 'FORGE_CONTAINER_CHANNEL_TAG: ' + dollar + '{{ steps.verify-tag.outputs.container_tag }}';
  if (!metadata.includes('type=sha,format=short,prefix=sha-')
    || metadata.includes('type=ref,event=tag')
    || metadata.includes(directChannelTag)) {
    errors.push('OCI release builds must publish an immutable SHA tag first, not mutable version/channel aliases.');
  }
  if (!build.includes('id: build') || !build.includes('push: true')
    || !build.includes('platforms: linux/amd64,linux/arm64')) {
    errors.push('OCI image build must expose its pushed multi-architecture manifest digest.');
  }
  if (buildIndex < 0 || manifestIndex <= buildIndex || signingIndex <= manifestIndex
    || !manifestVerification.includes(digestOutput)
    || !manifestVerification.includes('--platforms linux/amd64,linux/arm64')
    || !manifestVerification.includes('node scripts/verify-container-manifest.js')) {
    errors.push('OCI manifest validation must inspect the exact digest and require linux/amd64 and linux/arm64 before signing.');
  }
  if (buildIndex < 0 || signingIndex <= buildIndex || verificationIndex <= signingIndex
    || promotionIndex <= verificationIndex
    || !workflow.includes('id-token: write')
    || !signing.includes(digestOutput)
    || !signing.includes('cosign sign --yes')
    || !signatureVerification.includes(digestOutput)
    || !signatureVerification.includes('node scripts/verify-container-signature.js')) {
    errors.push('Container signature steps must sign and verify the exact digest from the immutable build output with the pinned GitHub OIDC workflow before alias promotion.');
  }
  if (buildIndex < 0 || promotionIndex <= buildIndex
    || !promotion.includes("if: github.ref_type == 'tag'")
    || !promotion.includes(digestOutput)
    || !promotion.includes(releaseOutput)
    || !promotion.includes(channelOutput)
    || !promotion.includes('node .forge-release-tools/scripts/promote-container-digest.js')) {
    errors.push('Verified release tags must be promoted only after the build, from its exact digest and signed-tag channel.');
  }
  const inspectCalls = typeof script === 'string'
    ? [...script.matchAll(/\['buildx',\s*'imagetools',\s*'inspect',\s*reference\]/g)].length
    : 0;
  if (typeof script !== 'string'
    || !script.includes('export function promoteContainerDigest')
    || !script.includes('classifyReleaseChannel')
    || inspectCalls !== 2
    || !script.includes("'imagetools', 'create'")
    || !script.includes('source digest differs')
    || !script.includes('not the requested immutable digest')
    || !script.includes('inspectDigestState')
    || !script.includes('if (existing.exists && tag === releaseTag)')
    || !script.includes('skipped-existing')
    || !script.includes('Immutable release tag ')
    || !script.includes('shell: false')) {
    errors.push('Container digest promoter must verify the source digest, skip matching existing tags, protect immutable version tags and safely update channel aliases without a shell.');
  }
  return errors;
}

export function inspectPypiPublishingWorkflow(source) {
  const errors = [];
  if (typeof source !== 'string' || !source.trim()) return ['PyPI publishing workflow is missing.'];
  if (!source.includes("- 'v*.*.*'")) errors.push('PyPI publishing must be restricted to semantic-version tags.');
  if (!source.includes('  quality-gates:\n    name: Reusable cross-platform release quality gates\n    uses: NetCore-Technologies/FORGE/.github/workflows/ci.yml@d2ddd83cdef57cc07620d4fbfe03d104709266bb')) {
    errors.push('PyPI publishing must wait for the shared cross-platform quality gates.');
  }
  if (!source.includes("if: \${{ vars.FORGE_RELEASE_ENABLED != 'true' }}")
    || !source.includes("if: \${{ vars.FORGE_RELEASE_ENABLED == 'true' }}")) {
    errors.push('PyPI build and publication must be disabled unless FORGE_RELEASE_ENABLED is exactly true.');
  }
  if (!source.includes('  release-disabled:') || !source.includes('Keep PyPI publishing disabled')) {
    errors.push('PyPI workflow must report when publication is intentionally disabled.');
  }
  const versionCheck = extractNamedJob(source, 'pypi-version-check');
  const versionRecheck = extractNamedJob(source, 'pypi-version-recheck');
  const build = extractNamedJob(source, 'build');
  const publish = extractNamedJob(source, 'publish');
  if (!versionCheck || !versionRecheck || !build || !publish) {
    errors.push('PyPI workflow must define version preflight/recheck, build and protected publish jobs.');
    return errors;
  }
  if (!versionCheck.includes('https://pypi.org/pypi/FORGE-ALL/\${version}/json')
    || !versionCheck.includes('already_published=true')
    || !versionCheck.includes('already_published=false')
    || !versionCheck.includes('outputs:')
    || !versionCheck.includes('already_published: \${{ steps.check.outputs.already_published }}')) {
    errors.push('PyPI must fail closed on unknown registry state and detect existing immutable versions before building.');
  }
  if (!build.includes('needs: [quality-gates, release-freeze-check, pypi-version-check]')
    || !build.includes("if: \${{ vars.FORGE_RELEASE_ENABLED == 'true' && needs.pypi-version-check.outputs.already_published != 'true' }}")
    || !build.includes('python -m build --sdist --wheel --outdir dist python')
    || !build.includes('python -m twine check dist/*')
    || !build.includes('actions/upload-artifact')
    || !build.includes('if-no-files-found: error')) {
    errors.push('PyPI build must run only for a new version after quality/freeze/registry gates and produce validated wheel and source distributions.');
  }
  if (!versionRecheck.includes('needs: build')
    || !versionRecheck.includes('https://pypi.org/pypi/FORGE-ALL/\${version}/json')
    || !versionRecheck.includes('already_published=true')
    || !versionRecheck.includes('already_published=false')) {
    errors.push('PyPI must re-check the complete immutable version after build and before entering protected publication.');
  }
  if (!publish.includes('needs: [build, pypi-version-recheck]')
    || !publish.includes("if: \${{ vars.FORGE_RELEASE_ENABLED == 'true' && needs.build.result == 'success' && needs.pypi-version-recheck.outputs.already_published != 'true' }}")
    || !publish.includes('environment:\n      name: pypi')
    || !publish.includes('permissions:\n      contents: read\n      id-token: write\n      actions: read')) {
    errors.push('PyPI publication must skip the complete version if files already exist and use the protected pypi environment with job-scoped OIDC/Actions permissions.');
  }
  if (source.slice(0, source.indexOf('jobs:')).includes('id-token: write')) {
    errors.push('PyPI OIDC write permission must not be granted globally.');
  }
  const signed = publish.indexOf('node .forge-release-tools/scripts/verify-release-tag.js "$FORGE_RELEASE_TAG"');
  const support = publish.indexOf('node .forge-release-tools/scripts/support-windows.js --verify-release --tag "$FORGE_RELEASE_TAG" --signer "$FORGE_RELEASE_SIGNING_FINGERPRINT"');
  const environment = publish.indexOf('node .forge-release-tools/scripts/verify-release-environment.js');
  const approval = publish.indexOf('node .forge-release-tools/scripts/verify-release-approvals.js');
  const action = publish.indexOf('uses: pypa/gh-action-pypi-publish@7245906fb61fa33a13554f9d5fb856fe61758086');
  if (signed < 0 || support < 0 || environment < 0 || approval < 0 || action < 0
    || !(signed < support && support < environment && environment < approval && approval < action)) {
    errors.push('PyPI must verify the signed tag, active support window, protected environment and independent approval before uploading.');
  }
  if (!publish.includes('path: .forge-release-tools')
    || !publish.includes('ref: main')
    || !publish.includes('node .forge-release-tools/scripts/release-freeze.js')) {
    errors.push('PyPI publishing must load and re-check current trusted release policy from main.');
  }
  if (!publish.includes('FORGE_RELEASE_SIGNING_PUBLIC_KEY: \${{ vars.FORGE_RELEASE_SIGNING_PUBLIC_KEY }}')
    || !publish.includes('FORGE_RELEASE_SIGNING_FINGERPRINT: \${{ vars.FORGE_RELEASE_SIGNING_FINGERPRINT }}')
    || !publish.includes('FORGE_RELEASE_ENVIRONMENT: pypi')
    || !publish.includes('GITHUB_ACTOR_ID: \${{ github.actor_id }}')
    || !publish.includes('GH_TOKEN: \${{ github.token }}')) {
    errors.push('PyPI publication must pin the tag signer and audit its exact protected environment and triggering actor.');
  }
  if (!publish.includes('skip-existing: true')) {
    errors.push('PyPI publication must safely skip distribution files already uploaded and retain skip-existing as a final race-condition guard.');
  }
  return errors;
}
export function inspectNpmTrustedPublishingWorkflow(source) {
  const errors = [];
  if (typeof source !== 'string' || !source.trim()) {
    return ['npm trusted-publishing workflow is missing.'];
  }
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => line === '  publish:');
  if (start === -1) return ['npm trusted-publishing workflow must define a publish job.'];
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[index])) {
      end = index;
      break;
    }
  }
  const job = lines.slice(start, end).join('\n');
  const root = lines.slice(0, start).join('\n');
  if (!job.includes("if: ${{ vars.FORGE_RELEASE_ENABLED == 'true' }}")) {
    errors.push('npm publish job must remain behind the explicit release-enabled switch.');
  }
  if (!job.includes('environment:\n      name: npm')) {
    errors.push('npm publishing must use the protected GitHub environment named npm.');
  }
  if (!job.includes('permissions:\n      contents: read\n      id-token: write')) {
    errors.push('npm trusted publishing must grant id-token: write only inside the gated publish job.');
  }
  if (root.includes('id-token: write')) {
    errors.push('OIDC write permission must not be granted globally to the workflow.');
  }
  if (!job.includes('uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1')
    || !job.includes('node-version: 24')
    || !job.includes('registry-url: https://registry.npmjs.org')
    || !job.includes('package-manager-cache: false')) {
    errors.push('npm publishing must configure Node.js 24 and the official registry without package-manager caching.');
  }
  const oidcStepIndex = job.indexOf('node .forge-release-tools/scripts/verify-github-oidc.js');
  const registryGuardIndex = job.indexOf('node .forge-release-tools/scripts/check-registry-availability.js --publication-guard --version');
  const stageStepIndex = job.indexOf('npm stage publish ./dist/*.tgz');
  if (oidcStepIndex === -1 || stageStepIndex === -1 || oidcStepIndex > stageStepIndex) {
    errors.push('npm publishing must validate the GitHub OIDC audience and exact workflow identity before publication.');
  }
  if (registryGuardIndex < 0 || registryGuardIndex > stageStepIndex
    || !job.includes("if: steps.npm-version.outputs.already_published != 'true'")) {
    errors.push('npm publishing must skip staging when the exact immutable version already exists in the public registry.');
  }
  if (!job.includes("if: steps.npm-version.outputs.already_published == 'true'")) {
    errors.push('npm publishing must explain when an existing immutable version is intentionally skipped.');
  }
  if (job.includes('npm publish dist/*.tgz') || job.includes('npm stage approve') || job.includes('npm stage reject')) {
    errors.push('npm automation must stage the signed tarball only; direct publishing and interactive stage approval or rejection are forbidden in CI.');
  }
  if (!job.includes('npm stage publish ./dist/*.tgz --access public --tag')
    || !job.includes('--provenance')) {
    errors.push('npm publishing must stage the prebuilt tarball with provenance and the verified release dist-tag.');
  }
  const summaryStepIndex = job.indexOf('awaiting maintainer approval in npm Staged Packages');
  if (summaryStepIndex < stageStepIndex || !job.includes('npm 2FA')
    || !job.includes('will not approve or publish it directly')) {
    errors.push('npm staged publishing must explain that final registry promotion requires human npm 2FA approval.');
  }
  if (!job.includes('FORGE_OIDC_AUDIENCE: npm:registry.npmjs.org')
    || !job.includes('FORGE_OIDC_WORKFLOW_FILE: .github/workflows/npm-publish.yml')) {
    errors.push('npm publishing must pin the registry OIDC audience and exact trusted-publisher workflow filename.');
  }
  if (!job.includes('path: .forge-release-tools') || !job.includes('ref: main')) {
    errors.push('npm publication must check out current trusted release helper tooling for immutable-version preflight.');
  }
  if (!job.includes('npm install --global npm@latest')) {
    errors.push('npm publishing must install an npm CLI version with trusted-publisher support.');
  }
  if (!job.includes('npm stage publish ./dist/*.tgz --access public --tag "${{ steps.verify-tag.outputs.npm_tag }}" --provenance')) {
    errors.push('npm publishing must stage the exact prebuilt tarball with provenance and the verified release dist-tag.');
  }
  const forbiddenCredentials = [
    { pattern: /secrets\.(?:NPM_TOKEN|NODE_AUTH_TOKEN|NPM_AUTOMATION_TOKEN)/i, label: 'repository npm token secrets' },
    { pattern: /(?:^|\n)\s*(?:NPM_TOKEN|NODE_AUTH_TOKEN|NPM_CONFIG_.*AUTH|NPM_CONFIG_USERCONFIG)\s*:/i, label: 'long-lived npm credential environment variables' },
    { pattern: /_authToken\s*=/i, label: 'npm auth-token configuration' },
    { pattern: /npm\s+config\s+(?:set|fix)\s+.*(?:token|auth)/i, label: 'npm token configuration commands' },
  ];
  for (const item of forbiddenCredentials) {
    if (item.pattern.test(job)) errors.push('npm trusted publishing must not use ' + item.label + '.');
  }
  return errors;
}

export function inspectWorkflowStepInputBlocks(source, label = 'Workflow') {
  if (typeof source !== 'string' || !source.trim()) return [label + ' source is missing.'];
  const errors = [];
  const steps = source.split(/\n(?=      - )/);
  for (let index = 0; index < steps.length; index += 1) {
    const withBlocks = steps[index].match(/^        with:\s*$/gm) || [];
    if (withBlocks.length > 1) {
      errors.push(label + ' step ' + (index + 1) + ' declares more than one with mapping.');
    }
  }
  return errors;
}

function extractNamedJob(source, name) {
  if (typeof source !== 'string') return '';
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => line === '  ' + name + ':');
  if (start < 0) return '';
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('  ') && !line.startsWith('    ') && line.trimEnd().endsWith(':')) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

export function inspectProtectedReleaseWorkflows({ npmPublish, releaseAssets, manualAudit }) {
  const errors = [];
  const inspectPublisher = (source, jobName, environmentName, publishMarker) => {
    const job = extractNamedJob(source, jobName);
    if (!job) {
      errors.push(environmentName + ' release workflow is missing its publishing job.');
      return;
    }
    if (!job.includes('FORGE_RELEASE_ENABLED ==')) {
      errors.push(environmentName + ' publishing job must remain behind FORGE_RELEASE_ENABLED.');
    }
    if (!job.includes('environment:\n      name: ' + environmentName)) {
      errors.push(environmentName + ' publishing job must use its protected GitHub environment.');
    }
    if (!job.includes('actions: read')) {
      errors.push(environmentName + ' publishing job requires Actions read permission for the protection audit.');
    }
    if (!job.includes('FORGE_RELEASE_ENVIRONMENT: ' + environmentName)) {
      errors.push(environmentName + ' publishing job must pass its exact environment name to the audit.');
    }
    const auditIndex = job.indexOf('node .forge-release-tools/scripts/verify-release-environment.js');
    const approvalIndex = job.indexOf('node .forge-release-tools/scripts/verify-release-approvals.js');
    const publishIndex = job.indexOf(publishMarker);
    if (auditIndex < 0 || publishIndex < 0 || auditIndex > publishIndex) {
      errors.push(environmentName + ' environment audit must run before its publishing action.');
    }
    if (approvalIndex < 0 || approvalIndex < auditIndex || approvalIndex > publishIndex) {
      errors.push(environmentName + ' workflow must verify this run\'s approved reviewer evidence after the environment audit and before publishing.');
    }
    if (!job.includes('FORGE_MINIMUM_RELEASE_APPROVALS: 1')) {
      errors.push(environmentName + ' workflow must make its minimum independent approval threshold explicit.');
    }
  };
  inspectPublisher(npmPublish, 'publish', 'npm', 'npm stage publish ./dist/*.tgz');
  inspectPublisher(releaseAssets, 'release', 'release', 'uses: softprops/action-gh-release@');
  const inspectAuthorizationJob = (source, jobName, environmentName, publisherJob, publisherEnvironmentOrder) => {
    const authorizationJob = extractNamedJob(source, jobName);
    const finalJob = extractNamedJob(source, publisherJob);
    if (!authorizationJob || !finalJob) {
      errors.push(environmentName + ' two-person authorization job is missing.');
      return;
    }
    if (!authorizationJob.includes('FORGE_RELEASE_ENABLED ==')) {
      errors.push(environmentName + ' first authorization job must remain behind the release-enabled switch.');
    }
    if (!authorizationJob.includes('environment:\n      name: ' + environmentName)
      || !authorizationJob.includes('actions: read')
      || !authorizationJob.includes('FORGE_RELEASE_ENVIRONMENT: ' + environmentName)
      || !authorizationJob.includes('node .forge-release-tools/scripts/verify-release-environment.js')
      || !authorizationJob.includes('node .forge-release-tools/scripts/verify-release-approvals.js')
      || !authorizationJob.includes('GITHUB_ACTOR_ID: ${{ github.actor_id }}')
      || authorizationJob.includes('FORGE_REQUIRED_APPROVAL_ENVIRONMENTS:')) {
      errors.push(environmentName + ' first authorization job must pass its own protected environment and verify its reviewer approval.');
    }
    const needsLine = finalJob.match(/^\s{4}needs:\s*(?:\[(.*?)\]|([A-Za-z0-9_-]+))\s*$/m);
    const requiredDependencies = needsLine
      ? (needsLine[1] ? needsLine[1].split(',').map((item) => item.trim()) : [needsLine[2]])
      : [];
    if (!requiredDependencies.includes(jobName)) {
      errors.push(publisherJob + ' must depend on the first protected environment approval job.');
    }
    if (!finalJob.includes('FORGE_REQUIRED_APPROVAL_ENVIRONMENTS: ' + publisherEnvironmentOrder)) {
      errors.push(publisherJob + ' must require distinct approvals in both npm and release environments.');
    }
    if (!finalJob.includes('GITHUB_ACTOR_ID: ${{ github.actor_id }}')) {
      errors.push(publisherJob + ' must identify the release-triggering actor when verifying independent approvals.');
    }
  };
  inspectAuthorizationJob(npmPublish, 'authorize-release', 'release', 'publish', 'npm,release');
  inspectAuthorizationJob(releaseAssets, 'authorize-npm', 'npm', 'release', 'release,npm');
  if (typeof manualAudit !== 'string' || !manualAudit.includes('  workflow_dispatch:')
    || manualAudit.includes('\n  push:') || manualAudit.includes('\n  schedule:')) {
    errors.push('Manual environment audit must be workflow_dispatch-only.');
  } else {
    if (!manualAudit.includes('contents: read') || !manualAudit.includes('actions: read')) {
      errors.push('Manual environment audit must use read-only contents and Actions permissions.');
    }
    if (!manualAudit.includes('run: npm run verify:environment')) {
      errors.push('Manual environment audit must run the shared release-environment verifier.');
    }
    if (!manualAudit.includes('FORGE_RELEASE_ENVIRONMENT: ${{ inputs.environment }}')
      || !manualAudit.includes('FORGE_RELEASE_TAG: ${{ inputs.release_tag }}')) {
      errors.push('Manual environment audit must pass the selected environment and candidate tag.');
    }
    if (manualAudit.includes('npm publish') || manualAudit.includes('softprops/action-gh-release') || manualAudit.includes('gh release create')) {
      errors.push('Manual environment audit must never publish or create a GitHub Release.');
    }
  }
  return errors;
}
export function inspectReleaseFreezeWorkflows({
  freezeScript,
  npmPublish,
  releaseAssets,
  releaseReadiness,
  containerPublish,
  pypiPublish,
} = {}) {
  const errors = [];
  if (typeof freezeScript !== 'string' || !freezeScript.includes('inspectReleaseFreezeConfiguration')
    || !freezeScript.includes('MAX_CONFIGURATION_BYTES = 32 * 1024')
    || !freezeScript.includes('MAX_WINDOWS = 64')
    || !freezeScript.includes('frozen: true')) {
    errors.push('Release freeze verifier must enforce bounded configuration and fail closed on invalid input.');
  }

  const inspectFreezePreflight = (workflow, authorizationJob, label) => {
    const preflight = extractNamedJob(workflow, 'release-freeze-check');
    const authorization = extractNamedJob(workflow, authorizationJob);
    if (!preflight) {
      errors.push(label + ' workflow is missing its release-freeze-check job.');
      return;
    }
    if (!preflight.includes("if: ${{ vars.FORGE_RELEASE_ENABLED == 'true' }}")
      || !preflight.includes('permissions:\n      contents: read')
      || !preflight.includes('FORGE_RELEASE_FREEZE_WINDOWS: ${{ vars.FORGE_RELEASE_FREEZE_WINDOWS }}')
      || !preflight.includes('run: node .forge-release-tools/scripts/release-freeze.js')
      || !preflight.includes('path: .forge-release-tools')
      || !preflight.includes('ref: main')) {
      errors.push(label + ' release-freeze-check must be release-gated, read-only and evaluate the repository freeze variable.');
    }
    const hasFreezeDependency = authorization && authorization.split('\n').some((line) => (
      line.trimStart().startsWith('needs:') && line.includes('release-freeze-check')
    ));
    if (!hasFreezeDependency) {
      errors.push(label + ' first approval/build job must depend on the release-freeze-check job.');
    }
  };
  inspectFreezePreflight(npmPublish, 'authorize-release', 'npm publishing');
  inspectFreezePreflight(releaseAssets, 'authorize-npm', 'GitHub Release');
  if (pypiPublish) inspectFreezePreflight(pypiPublish, 'build', 'PyPI publishing');

  const inspectPublisher = (workflow, jobName, label) => {
    const job = extractNamedJob(workflow, jobName);
    if (!job || !job.includes('FORGE_RELEASE_FREEZE_WINDOWS: ${{ vars.FORGE_RELEASE_FREEZE_WINDOWS }}')
      || !job.includes('run: node .forge-release-tools/scripts/release-freeze.js')
      || !job.includes('run: npm run check')) {
      errors.push(label + ' publishing job must re-check the configured freeze windows in the full release checks.');
    }
  };
  inspectPublisher(npmPublish, 'publish', 'npm');
  inspectPublisher(releaseAssets, 'release', 'GitHub Release');

  const readiness = extractNamedJob(releaseReadiness, 'preflight');
  if (!readiness
    || !readiness.includes('FORGE_RELEASE_FREEZE_WINDOWS: ${{ vars.FORGE_RELEASE_FREEZE_WINDOWS }}')
    || !readiness.includes('run: npm run check')) {
    errors.push('Candidate readiness must evaluate the configured release freeze windows.');
  }

  const container = extractNamedJob(containerPublish, 'publish');
  const freezeIndex = container.indexOf('run: node .forge-release-tools/scripts/release-freeze.js');
  const buildIndex = container.indexOf('uses: docker/build-push-action@');
  if (!container
    || freezeIndex < 0
    || buildIndex < 0
    || freezeIndex > buildIndex
    || !container.includes("if: github.ref_type == 'tag'")
    || !container.includes('FORGE_RELEASE_FREEZE_WINDOWS: ${{ vars.FORGE_RELEASE_FREEZE_WINDOWS }}')
    || !container.includes('path: .forge-release-tools')
    || !container.includes('node .forge-release-tools/scripts/promote-container-digest.js')) {
    errors.push('Versioned container publication must check release freezes before the image build/push action.');
  }
  return errors;
}

export function inspectAptCandidateWorkflow(source) {
  const errors = [];
  if (typeof source !== 'string' || !source.trim()) return ['Signed APT candidate workflow is missing.'];
  if (!source.includes('workflow_dispatch:')) errors.push('APT candidate workflow must be manual-only.');
  if (!source.includes('contents: read')) errors.push('APT candidate workflow must keep repository permissions read-only.');
  if (source.includes('contents: write') || source.includes('actions/deploy-pages') || source.includes('softprops/action-gh-release')) {
    errors.push('APT candidate workflow must not publish, deploy Pages or create releases.');
  }
  if (!source.includes('scripts/build-deb.sh') || !source.includes('scripts/build-apt-repo.sh')) {
    errors.push('APT candidate workflow must build both the Debian package and signed repository metadata.');
  }
  if (!source.includes('actions/upload-artifact')) errors.push('APT candidate workflow must preserve the candidate as a review artifact.');
  return errors;
}


const ARTIFACT_RETENTION_POLICY = Object.freeze([
  {
    label: 'Release preflight',
    workflow: 'release-readiness.yml',
    expectedName: 'forge-release-preflight-${{ steps.candidate-source.outputs.sha }}',
    retentionDays: 14,
  },
  {
    label: 'Packaging validation',
    workflow: 'packaging-validation.yml',
    expectedName: 'forge-deb-apt-validation-${{ github.sha }}',
    retentionDays: 7,
  },
  {
    label: 'Signed APT candidate',
    workflow: 'apt-repository-candidate.yml',
    expectedName: 'forge-apt-repository-candidate-${{ github.sha }}',
    retentionDays: 14,
  },
]);


export function inspectCandidatePromotionWorkflow({
  promotionScript,
  workflow,
  packageScripts,
} = {}) {
  const errors = [];
  if (typeof promotionScript !== 'string'
    || !promotionScript.includes('createPromotionRecord')
    || !promotionScript.includes('inspectPromotionRecord')
    || !promotionScript.includes('verifyPromotionRecord')
    || !promotionScript.includes('awaiting-human-review')
    || !promotionScript.includes('published: false')) {
    errors.push('Candidate promotion record implementation must verify its digest and remain explicitly review-only.');
  }
  if (!packageScripts || packageScripts['release:record'] !== 'node scripts/release-promotion.js') {
    errors.push('Candidate promotion record command must be exposed through the release:record npm script.');
  }
  const preflight = extractNamedJob(workflow, 'preflight');
  if (!preflight) return [...errors, 'Release candidate preparation job is missing for promotion record checks.'];
  const bundleVerifyIndex = preflight.indexOf('run: node scripts/verify-release-artifacts.js dist');
  const createIndex = preflight.indexOf('npm run release:record -- create dist dist-promotion-record.json');
  const recordVerifyIndex = preflight.indexOf('npm run release:record -- verify dist dist-promotion-record.json');
  const uploadIndex = preflight.indexOf('uses: actions/upload-artifact@');
  if (bundleVerifyIndex < 0 || createIndex < 0 || recordVerifyIndex < 0
    || uploadIndex < 0 || bundleVerifyIndex > createIndex
    || createIndex > recordVerifyIndex || recordVerifyIndex > uploadIndex) {
    errors.push('Candidate promotion record must be created and independently verified after the artifact bundle and before upload.');
  }
  const createStepStart = preflight.indexOf('      - name: Create a source-pinned candidate promotion record');
  const verifyStepStart = preflight.indexOf('      - name: Independently verify the candidate promotion record', createStepStart);
  const createStep = createStepStart >= 0 && verifyStepStart > createStepStart
    ? preflight.slice(createStepStart, verifyStepStart) : '';
  if (!createStep.includes('FORGE_CANDIDATE_SOURCE_SHA: ${{ steps.candidate-source.outputs.sha }}')
    || !createStep.includes("FORGE_CANDIDATE_SOURCE_REF: ${{ github.event_name == 'schedule' && 'refs/heads/latest/development' || github.ref }}")
    || !createStep.includes('FORGE_CANDIDATE_WORKFLOW_PATH: .github/workflows/release-readiness.yml')) {
    errors.push('Candidate promotion record must bind the actual prepared source commit, source ref and workflow path.');
  }
  const uploadStart = preflight.indexOf('uses: actions/upload-artifact@');
  const uploadPathStart = uploadStart >= 0 ? preflight.indexOf('          path:', uploadStart) : -1;
  const uploadPathEnd = uploadPathStart >= 0 ? preflight.indexOf('          if-no-files-found:', uploadPathStart) : -1;
  const uploadPaths = uploadPathStart >= 0 && uploadPathEnd > uploadPathStart
    ? preflight.slice(uploadPathStart, uploadPathEnd) : '';
  if (!uploadPaths.includes('dist-promotion-record.json')) {
    errors.push('Candidate review artifact must include the independently verified promotion record sidecar.');
  }
  if (!preflight.includes('Promotion record: dist-promotion-record.json (awaiting human review; not a publish authorization)')) {
    errors.push('Candidate preparation summary must state that its promotion record is review-only and not a publish authorization.');
  }
  return errors;
}
export function inspectReleaseRollbackWorkflow({
  rollbackScript,
  releaseAssets,
  packageScripts,
} = {}) {
  const errors = [];
  if (typeof rollbackScript !== 'string'
    || !rollbackScript.includes('createReleaseRollbackManifest')
    || !rollbackScript.includes('inspectReleaseRollbackManifest')
    || !rollbackScript.includes('verifyReleaseRollbackManifest')
    || !rollbackScript.includes('verifyPreviousRegistryEvidence')
    || !rollbackScript.includes('automaticExecution: false')
    || !rollbackScript.includes('npmIntegrity')
    || !rollbackScript.includes('ociDigest')) {
    errors.push('Release rollback manifest must bind verified package integrity, immutable OCI digest and manual-only instructions.');
  }
  if (!packageScripts || packageScripts['release:rollback'] !== 'node scripts/release-rollback.js') {
    errors.push('Release rollback manifest must be exposed through the release:rollback npm script.');
  }
  const release = extractNamedJob(releaseAssets, 'release');
  if (!release) return [...errors, 'Protected GitHub Release job is missing for rollback manifest creation.'];
  if (!release.includes('packages: read')
    || !release.includes('docker/login-action@dbcb813823bdd20940b903addbd779551569679f')
    || !release.includes('registry: ghcr.io')
    || !release.includes('docker/setup-buildx-action@f87e5991a6d7451dcb8d9637bfbc97413f497069')) {
    errors.push('Release rollback workflow must use scoped read-only GHCR access to inspect previous immutable image digests.');
  }
  const provenance = release.indexOf('npm run verify:provenance -- dist');
  const create = release.indexOf('npm run release:rollback -- create release-rollback-manifest.json');
  const verify = release.indexOf('npm run release:rollback -- verify release-rollback-manifest.json');
  const createStepStart = release.indexOf('      - name: Create a rollback manifest from the previous verified release');
  const verifyStepStart = release.indexOf('      - name: Independently verify manifest and live npm and OCI registry evidence', createStepStart);
  const signStepStart = release.indexOf('      - name: Sign rollback manifest with the pinned release key', verifyStepStart);
  const createStep = createStepStart >= 0 && verifyStepStart > createStepStart
    ? release.slice(createStepStart, verifyStepStart) : '';
  const verifyStep = verifyStepStart >= 0 && signStepStart > verifyStepStart
    ? release.slice(verifyStepStart, signStepStart) : '';
  if (!createStep.includes('GNUPGHOME: ${{ runner.temp }}/forge-release-gnupg')
    || !verifyStep.includes('GNUPGHOME: ${{ runner.temp }}/forge-release-gnupg')) {
    errors.push('Rollback tag-signature verification must use the same isolated GPG home containing the pinned release public key.');
  }
  const sign = release.indexOf('--armor --detach-sign --output release-rollback-manifest.json.asc');
  const signatureVerify = release.indexOf('gpg --batch --status-fd=1 --verify release-rollback-manifest.json.asc release-rollback-manifest.json');
  const publish = release.indexOf('uses: softprops/action-gh-release@8a0cd651e5b2365bd640854a3fa5dfc70e4875f3');
  if (provenance < 0 || create < 0 || verify < 0 || sign < 0 || signatureVerify < 0 || publish < 0
    || provenance > create || create > verify || verify > sign || sign > signatureVerify || signatureVerify > publish) {
    errors.push('Rollback manifest must be generated and registry-verified after build provenance, signed, and verified before GitHub Release publication.');
  }
  if (!release.includes('FORGE_RELEASE_SIGNING_PRIVATE_KEY: ${{ secrets.FORGE_RELEASE_SIGNING_PRIVATE_KEY }}')
    || !release.includes('FORGE_RELEASE_SIGNING_PASSPHRASE: ${{ secrets.FORGE_RELEASE_SIGNING_PASSPHRASE }}')
    || !release.includes('FORGE_RELEASE_SIGNING_PUBLIC_KEY: ${{ vars.FORGE_RELEASE_SIGNING_PUBLIC_KEY }}')
    || !release.includes('FORGE_RELEASE_SIGNING_FINGERPRINT: ${{ vars.FORGE_RELEASE_SIGNING_FINGERPRINT }}')
    || !release.includes('[GNUPG:] VALIDSIG $expected_fingerprint')) {
    errors.push('Rollback manifest signature must use and verify the pinned release signing key.');
  }
  const filesIndex = release.indexOf('          files: |');
  const files = filesIndex >= 0 ? release.slice(filesIndex) : '';
  if (!files.includes('            release-rollback-manifest.json\n')
    || !files.includes('            release-rollback-manifest.json.asc')) {
    errors.push('GitHub Release assets must include the rollback manifest and its detached signature.');
  }
  if (release.includes('npm run release:rollback -- execute')
    || release.includes('npm dist-tag add')
    || release.includes('docker buildx imagetools create')) {
    errors.push('Release rollback workflow must never execute recovery or registry mutation commands.');
  }
  return errors;
}

export function inspectPreviousVersionRestorationGuide(source) {
  const errors = [];
  if (typeof source !== 'string' || !source.trim()) {
    return ['Previous-version restoration runbook is missing or empty.'];
  }
  const required = [
    'operator-confirmation-required',
    'no-prior-release-in-channel',
    'gpg --status-fd=1 --verify',
    'VALIDSIG',
    'npm run release:rollback -- verify release-rollback-manifest.json',
    'Staged Packages',
    'npm dist-tag add @netcore-technologies/forge@PREVIOUS_VERSION CHANNEL',
    'docker buildx imagetools create',
    'ghcr.io/netcore-technologies/forge@sha256:PREVIOUS_MANIFEST_DIGEST',
    "--format '{{json .Manifest}}'",
    'docker pull ghcr.io/netcore-technologies/forge@sha256:PREVIOUS_MANIFEST_DIGEST',
    '--package=@netcore-technologies/forge@PREVIOUS_VERSION',
    'never executes registry changes automatically',
  ];
  for (const marker of required) {
    if (!source.includes(marker)) errors.push('Previous-version restoration runbook is missing required evidence or operator procedure: ' + marker + '.');
  }
  const fence = String.fromCharCode(96).repeat(3);
  const fences = source.split(/\r?\n/).filter((line) => line.trim().startsWith(fence)).length;
  if (fences === 0 || fences % 2 !== 0) {
    errors.push('Previous-version restoration runbook contains unbalanced shell or inspection code blocks.');
  }
  if (/\bnpm\s+unpublish\b/i.test(source)
    || /\bnpm\s+stage\s+approve\b/i.test(source)) {
    errors.push('Previous-version restoration runbook must not unpublish packages or automatically approve npm stages.');
  }
  if (!source.includes('Stop and escalate rather than improvising')
    || !source.includes('independent approver')
    || !source.includes('post-rollback smoke/provenance checks')) {
    errors.push('Previous-version restoration runbook must include explicit stop conditions, independent approval and post-rollback verification.');
  }
  return errors;
}

export function inspectReleaseSupportWorkflows({
  supportScript, supportRegistry, packageScripts, packageVersion, npmPublish, releaseAssets, containerPublish, pypiPublish,
} = {}) {
  const errors = [];
  if (typeof supportScript !== 'string' || !supportScript.includes('inspectSupportRegistry')
    || !supportScript.includes('verifyReleaseSupportRecord') || !supportScript.includes('fullSupportUntil')
    || !supportScript.includes('securitySupportUntil') || !supportScript.includes('end-of-life')) {
    errors.push('Release support-window implementation must validate full and security end dates and derive end-of-life status.');
  }
  if (!packageScripts || packageScripts['support:windows'] !== 'node scripts/support-windows.js'
    || packageScripts['check:support'] !== 'node scripts/support-windows.js --check'
    || typeof packageScripts.check !== 'string' || !packageScripts.check.includes('npm run check:support')) {
    errors.push('Support-window preview, drift check and full npm quality gate must be exposed through package scripts.');
  }
  let registry;
  try { registry = JSON.parse(supportRegistry); } catch { registry = null; }
  if (!registry || registry.schemaVersion !== 1 || !Array.isArray(registry.releases) || registry.releases.length > 500) {
    errors.push('Support-window registry must be a bounded schema-version-one release array.');
  }
  const envTag = 'FORGE_RELEASE_TAG: ' + '${{ github.ref_name }}';
  const envSigner = 'FORGE_RELEASE_SIGNING_FINGERPRINT: ' + '${{ vars.FORGE_RELEASE_SIGNING_FINGERPRINT }}';
  const npmCommand = 'node .forge-release-tools/scripts/support-windows.js --verify-release --tag "$FORGE_RELEASE_TAG" --signer "$FORGE_RELEASE_SIGNING_FINGERPRINT"';
  const scriptCommand = 'node .forge-release-tools/scripts/support-windows.js --verify-release --tag "$FORGE_RELEASE_TAG" --signer "$FORGE_RELEASE_SIGNING_FINGERPRINT"';
  const verify = (source, jobName, publishMarker, label, command, tagOnly = false) => {
    const job = extractNamedJob(source, jobName);
    if (!job) { errors.push(label + ' publishing job is missing.'); return; }
    const signed = job.indexOf('node .forge-release-tools/scripts/verify-release-tag.js "$FORGE_RELEASE_TAG"');
    const gated = job.indexOf(command);
    const published = job.indexOf(publishMarker);
    if (signed < 0 || gated < 0 || published < 0 || signed > gated || gated > published) {
      errors.push(label + ' must verify the approved support record after tag signature validation and before publishing.');
    }
    const stepStart = job.lastIndexOf('      - name: Verify the approved support window for the signed release', gated);
    const nextStep = stepStart >= 0 ? job.indexOf('\n      - name:', stepStart + 1) : -1;
    const step = stepStart >= 0 ? job.slice(stepStart, nextStep > stepStart ? nextStep : job.length) : '';
    if (!step.includes(envTag) || !step.includes(envSigner)) {
      errors.push(label + ' support gate must use the pushed tag and pinned release signer.');
    }
    if (tagOnly && !step.includes("if: github.ref_type == 'tag'")) {
      errors.push(label + ' support gate must run only for versioned tag images, not development branch builds.');
    }
  };
  if (typeof packageVersion !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(packageVersion)) {
    errors.push('Support-window release check requires a valid current package version.');
  }
  verify(npmPublish, 'publish', 'npm stage publish ./dist/*.tgz', 'npm', npmCommand);
  verify(releaseAssets, 'release', 'uses: softprops/action-gh-release@8a0cd651e5b2365bd640854a3fa5dfc70e4875f3', 'GitHub Release', npmCommand);
  verify(containerPublish, 'publish', 'uses: docker/build-push-action@c3c9e263c25d99ce0380d002d59b67737d91b0dc', 'OCI', scriptCommand, true);
  verify(pypiPublish, 'publish', 'uses: pypa/gh-action-pypi-publish@7245906fb61fa33a13554f9d5fb856fe61758086', 'PyPI', scriptCommand);
  return errors;
}
export function inspectScheduledReleasePreparationWorkflow(source) {
  const errors = [];
  if (typeof source !== 'string' || !source.trim()) {
    return ['Scheduled release preparation workflow is missing.'];
  }
  if (!source.includes("  schedule:\n    - cron: '23 4 * * 1'")) {
    errors.push('Release preparation must have a weekly Monday 04:23 UTC schedule.');
  }
  if (!source.includes('workflow_dispatch:')) {
    errors.push('Release preparation must remain manually dispatchable.');
  }
  if (!source.includes("ref: ${{ github.event_name == 'schedule' && 'latest/development' || github.sha }}")) {
    errors.push('Scheduled preparation must check out the latest development branch and event-driven runs must stay pinned to their triggering commit.');
  }
  if (!source.includes('id: candidate-source')
    || !source.includes('git rev-parse --verify HEAD')
    || !source.includes('steps.candidate-source.outputs.sha')) {
    errors.push('Release preparation must record and use the exact prepared source commit SHA.');
  }
  if (!source.includes('name: forge-release-preflight-${{ steps.candidate-source.outputs.sha }}')
    || !source.includes('retention-days: 14')
    || !source.includes('if-no-files-found: error')) {
    errors.push('Release preparation must name its review artifact with the exact prepared source commit SHA and enforce fail-closed 14-day retention.');
  }
  if (!source.includes('if: always()')
    || !source.includes('GITHUB_STEP_SUMMARY')
    || !source.includes('No tag, GitHub Release, npm package, or OCI image was published.')) {
    errors.push('Release preparation must write a final no-publish workflow summary, including failure outcomes.');
  }
  const forbidden = [
    'npm publish',
    'softprops/action-gh-release',
    'docker/build-push-action',
    'gh release create',
    'git push origin',
  ];
  for (const marker of forbidden) {
    if (source.includes(marker)) errors.push('Scheduled release preparation must not perform publishing action: ' + marker + '.');
  }
  if (!source.includes('npm pack --ignore-scripts --pack-destination dist')
    || !source.includes('npm sbom --sbom-format spdx')
    || !source.includes('sha256sum --check SHA256SUMS')
    || !source.includes('node scripts/verify-release-artifacts.js dist')) {
    errors.push('Scheduled release preparation must build and independently verify the archive, SBOM and checksums.');
  }
  return errors;
}

export function inspectRegistryAvailabilityWorkflow(source) {
  const errors = [];
  if (typeof source !== 'string' || !source.trim()) return ['Release readiness workflow is missing for npm availability preflight.'];
  const marker = 'name: Check npm version availability for an explicit candidate';
  const start = source.indexOf(marker);
  if (start === -1) return ['Release readiness workflow must check npm version availability for an explicit candidate.'];
  const next = source.indexOf('      - name:', start + marker.length);
  const block = source.slice(start, next === -1 ? source.length : next);
  if (!block.includes("github.event_name == 'workflow_dispatch'")) {
    errors.push('npm registry availability check must only run for a manually dispatched candidate.');
  }
  if (!block.includes('inputs.candidate_version !=')) {
    errors.push('npm registry availability check must require an explicit candidate version.');
  }
  if (!block.includes('npm run check:registry -- --version "$FORGE_CANDIDATE_VERSION"')) {
    errors.push('npm registry availability check must pass the candidate version as a quoted argument.');
  }
  return errors;
}

export function inspectArtifactRetentionPolicy({
  releaseReadiness,
  packagingValidation,
  aptCandidate,
} = {}) {
  const errors = [];
  const supplied = [releaseReadiness, packagingValidation, aptCandidate];
  for (let index = 0; index < ARTIFACT_RETENTION_POLICY.length; index += 1) {
    const specification = ARTIFACT_RETENTION_POLICY[index];
    const source = supplied[index];
    if (typeof source !== 'string' || !source.trim()) {
      errors.push(specification.label + ' workflow is missing for artifact retention validation.');
      continue;
    }
    const lines = source.split(String.fromCharCode(10));
    const uploadStarts = [];
    for (let position = 0; position < lines.length; position += 1) {
      const current = lines[position].trimStart();
      if (!current.startsWith('uses: actions/upload-artifact@')
        && !current.startsWith('- uses: actions/upload-artifact@')) continue;
      let start = position;
      if (current.startsWith('uses:')) {
        start = position - 1;
        while (start >= 0 && !lines[start].trimStart().startsWith('- ')) start -= 1;
      }
      if (start < 0) continue;
      uploadStarts.push(start);
    }
    if (uploadStarts.length !== 1) {
      errors.push(specification.label + ' workflow must contain exactly one actions/upload-artifact step.');
      continue;
    }
    const start = uploadStarts[0];
    const indent = lines[start].length - lines[start].trimStart().length;
    let end = lines.length;
    for (let position = start + 1; position < lines.length; position += 1) {
      const line = lines[position];
      if (!line.trim()) continue;
      const lineIndent = line.length - line.trimStart().length;
      if (lineIndent <= indent && line.trimStart().startsWith('- ')) {
        end = position;
        break;
      }
    }
    const block = lines.slice(start, end);
    const field = (name) => {
      const prefix = name + ':';
      const values = block
        .map((line) => line.trim())
        .filter((line) => line.startsWith(prefix))
        .map((line) => line.slice(prefix.length).trim());
      return values.length === 1 ? values[0] : null;
    };
    if (field('name') !== specification.expectedName) {
      errors.push(specification.label + ' artifact name must be exactly "' + specification.expectedName + '".');
    }
    const retention = field('retention-days');
    if (!retention || !/^[0-9]+$/.test(retention) || Number(retention) !== specification.retentionDays) {
      errors.push(specification.label + ' artifact retention must be exactly ' + specification.retentionDays + ' days.');
    }
    if (field('if-no-files-found') !== 'error') {
      errors.push(specification.label + ' must fail when its artifact files are missing.');
    }
    if (!field('path')) {
      errors.push(specification.label + ' artifact upload must declare an explicit path.');
    }
  }
  return errors;
}

export function inspectReleaseCandidate({ manifest, lockfile, packlist, changelog, candidateVersion = '', releaseTag = '' }) {
  const errors = [
    ...inspectReleaseMetadata({ manifest, lockfile, candidateVersion, releaseTag }),
    ...inspectPackageFiles(packlist?.files),
    ...inspectPackageBudget(packlist),
    ...inspectReleaseNotes(changelog, manifest?.version),
  ];
  return { ok: errors.length === 0, errors };
}

function parsePackOutput(output) {
  const first = output.indexOf('[');
  const last = output.lastIndexOf(']');
  if (first < 0 || last < first) throw new Error('npm pack did not return the expected JSON file manifest.');
  const parsed = JSON.parse(output.slice(first, last + 1));
  if (!Array.isArray(parsed) || parsed.length !== 1) throw new Error('npm pack must produce exactly one package archive.');
  return parsed[0];
}

function run() {
  const root = process.cwd();
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lockfile = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const changelog = readFileSync(path.join(root, 'docs', 'CHANGELOG.md'), 'utf8');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packed = spawnSync(npm, ['pack', '--dry-run', '--ignore-scripts', '--json', '--loglevel=error'], {
    cwd: root, encoding: 'utf8', timeout: 60000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, shell: process.platform === 'win32',
  });
  if (packed.error) throw packed.error;
  if (packed.status !== 0) throw new Error((packed.stderr || packed.stdout || 'npm pack preflight failed').trim());
  const packlist = parsePackOutput(packed.stdout || '');
  const report = inspectReleaseCandidate({
    manifest, lockfile, packlist, changelog,
    candidateVersion: process.env.FORGE_CANDIDATE_VERSION || '',
    releaseTag: process.env.FORGE_RELEASE_TAG || '',
  });
  for (const [label, file] of [
    ['npm', '.github/workflows/npm-publish.yml'],
    ['GitHub Release', '.github/workflows/release-assets.yml'],
    ['PyPI', '.github/workflows/publish-pypi.yml'],
    ['OCI', '.github/workflows/container-publish.yml'],
  ]) {
    report.errors.push(...inspectWorkflowStepInputBlocks(readFileSync(path.join(root, file), 'utf8'), label));
  }
  report.errors.push(...inspectReleaseWorkflowGuards({
    npmPublish: readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8'),
    releaseAssets: readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8'),
    containerPublish: readFileSync(path.join(root, '.github/workflows/container-publish.yml'), 'utf8'),
  }));
  report.errors.push(...inspectContainerDigestPromotion({
    workflow: readFileSync(path.join(root, '.github/workflows/container-publish.yml'), 'utf8'),
    script: readFileSync(path.join(root, 'scripts/promote-container-digest.js'), 'utf8'),
  }));
  report.errors.push(...inspectAptCandidateWorkflow(
    readFileSync(path.join(root, '.github/workflows/apt-repository-candidate.yml'), 'utf8'),
  ));
  report.errors.push(...inspectNpmTrustedPublishingWorkflow(
    readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8'),
  ));
  report.errors.push(...inspectPypiPublishingWorkflow(
    readFileSync(path.join(root, '.github/workflows/publish-pypi.yml'), 'utf8'),
  ));
  report.errors.push(...inspectProtectedReleaseWorkflows({
    npmPublish: readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8'),
    releaseAssets: readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8'),
    manualAudit: readFileSync(path.join(root, '.github/workflows/release-environment-audit.yml'), 'utf8'),
  }));
  report.errors.push(...inspectReleaseFreezeWorkflows({
    freezeScript: readFileSync(path.join(root, 'scripts/release-freeze.js'), 'utf8'),
    npmPublish: readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8'),
    releaseAssets: readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8'),
    releaseReadiness: readFileSync(path.join(root, '.github/workflows/release-readiness.yml'), 'utf8'),
    containerPublish: readFileSync(path.join(root, '.github/workflows/container-publish.yml'), 'utf8'),
    pypiPublish: readFileSync(path.join(root, '.github/workflows/publish-pypi.yml'), 'utf8'),
  }));
  report.errors.push(...inspectArtifactRetentionPolicy({
    releaseReadiness: readFileSync(path.join(root, '.github/workflows/release-readiness.yml'), 'utf8'),
    packagingValidation: readFileSync(path.join(root, '.github/workflows/packaging-validation.yml'), 'utf8'),
    aptCandidate: readFileSync(path.join(root, '.github/workflows/apt-repository-candidate.yml'), 'utf8'),
  }));
  report.errors.push(...inspectCandidatePromotionWorkflow({
    promotionScript: readFileSync(path.join(root, 'scripts/release-promotion.js'), 'utf8'),
    workflow: readFileSync(path.join(root, '.github/workflows/release-readiness.yml'), 'utf8'),
    packageScripts: manifest.scripts,
  }));
  report.errors.push(...inspectReleaseRollbackWorkflow({
    rollbackScript: readFileSync(path.join(root, 'scripts/release-rollback.js'), 'utf8'),
    releaseAssets: readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8'),
    packageScripts: manifest.scripts,
  }));
  report.errors.push(...inspectPreviousVersionRestorationGuide(
    readFileSync(path.join(root, 'docs/ROLLBACK.md'), 'utf8'),
  ));
  report.errors.push(...inspectReleaseSupportWorkflows({
    supportScript: readFileSync(path.join(root, 'scripts/support-windows.js'), 'utf8'),
    supportRegistry: readFileSync(path.join(root, 'support/registry.json'), 'utf8'),
    packageScripts: manifest.scripts,
    packageVersion: manifest.version,
    npmPublish: readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8'),
    releaseAssets: readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8'),
    containerPublish: readFileSync(path.join(root, '.github/workflows/container-publish.yml'), 'utf8'),
    pypiPublish: readFileSync(path.join(root, '.github/workflows/publish-pypi.yml'), 'utf8'),
  }));
  report.errors.push(...inspectScheduledReleasePreparationWorkflow(
    readFileSync(path.join(root, '.github/workflows/release-readiness.yml'), 'utf8'),
  ));
  report.errors.push(...inspectRegistryAvailabilityWorkflow(
    readFileSync(path.join(root, '.github/workflows/release-readiness.yml'), 'utf8'),
  ));
  report.ok = report.errors.length === 0;
  if (!report.ok) {
    process.stderr.write(report.errors.join('\n') + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write('Release preflight passed for ' + manifest.name + '@' + manifest.version + ': ' + packlist.files.length + ' package files inspected. No release was created or published.\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { run(); }
  catch (cause) {
    process.stderr.write('Release preflight failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
