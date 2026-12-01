import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectPackageBudget, inspectPackageFiles, inspectReleaseCandidate, inspectReleaseMetadata, inspectReleaseNotes, inspectContainerDigestPromotion, inspectReleaseWorkflowGuards, inspectAptCandidateWorkflow, inspectArtifactRetentionPolicy, inspectRegistryAvailabilityWorkflow, inspectNpmTrustedPublishingWorkflow, inspectProtectedReleaseWorkflows, inspectReleaseFreezeWorkflows, inspectScheduledReleasePreparationWorkflow, inspectCandidatePromotionWorkflow, inspectReleaseRollbackWorkflow, inspectPreviousVersionRestorationGuide, inspectReleaseSupportWorkflows, inspectPypiPublishingWorkflow, inspectWorkflowStepInputBlocks } from '../scripts/check-release.js';

function manifest() {
  return {
    name: '@netcore-technologies/forge',
    version: '0.1.0',
    engines: { node: '>=22.14.0' },
    publishConfig: { access: 'public' },
    bin: { forge: './bin/forge.js' },
    files: ['bin/', 'src/', 'build/', 'README.md', 'docs/LICENSE', 'docs/CHANGELOG.md'],
    scripts: { prepack: 'npm run check' },
  };
}
function lockfile() {
  return {
    name: '@netcore-technologies/forge',
    version: '0.1.0',
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: '@netcore-technologies/forge', version: '0.1.0' } },
  };
}
function packageFiles() {
  return [
    'package.json', 'README.md', 'docs/LICENSE', 'bin/forge.js', 'src/cli.js', 'src/gui.js',
    'src/verify.js', 'src/lockfile-integrity.js', 'src/policy.js', 'src/replay.js', 'src/evidence.js', 'docs/CHANGELOG.md',
    'src/gui/index.html', 'src/gui/dashboard.js', 'src/gui/dashboard.css',
    'build/ui/asset-manifest.json', 'build/ui/index.html',
    'build/ui/assets/dashboard.css', 'build/ui/assets/dashboard.js', 'build/ui/assets/forge-mark.svg',
  ].map((file) => ({ path: file, size: 100 }));
}

function releaseNotes() {
  return [
    '# Changelog',
    '',
    '## [0.1.0] - Unreleased',
    '',
    '### Added',
    '- A meaningful CLI feature.',
    '- A meaningful GUI feature.',
    '',
    '### Security',
    '- A security boundary verified by tests.',
    '',
  ].join(String.fromCharCode(10));
}

test('release preflight accepts matching package metadata and runtime files', () => {
  const report = inspectReleaseCandidate({
    manifest: manifest(), lockfile: lockfile(), packlist: { files: packageFiles(), size: 16000, unpackedSize: 2000 },
    candidateVersion: '0.1.0', releaseTag: 'v0.1.0', changelog: releaseNotes(),
  });
  assert.equal(report.ok, true, report.errors.join('\n'));
  assert.deepEqual(report.errors, []);
});

test('release preflight rejects shipping raw GUI source or the release artifact directory', () => {
  const rawGui = manifest();
  rawGui.files = [...rawGui.files, 'ui/'];
  const rawGuiErrors = inspectReleaseMetadata({ manifest: rawGui, lockfile: lockfile() });
  assert.ok(rawGuiErrors.some((message) => message.includes('raw ui/ source tree')));
  const releaseOutput = manifest();
  releaseOutput.files = [...releaseOutput.files, 'dist/'];
  const releaseOutputErrors = inspectReleaseMetadata({ manifest: releaseOutput, lockfile: lockfile() });
  assert.ok(releaseOutputErrors.some((message) => message.includes('dist/ because that directory is reserved')));
});

test('release preflight rejects incomplete dependency graph and missing package integrity', () => {
  const invalid = lockfile();
  invalid.packages['node_modules/example'] = {
    name: 'example',
    version: '1.0.0',
    resolved: 'https://registry.npmjs.org/example/-/example-1.0.0.tgz',
  };
  const errors = inspectReleaseMetadata({ manifest: manifest(), lockfile: invalid });
  assert.ok(errors.some((message) => message.includes('without an integrity digest')));
});

test('release preflight rejects manifest and lockfile drift', () => {
  const lock = lockfile();
  lock.version = '0.1.1';
  const errors = inspectReleaseMetadata({ manifest: manifest(), lockfile: lock });
  assert.ok(errors.some((message) => message.includes('version does not match')));
});

test('release preflight rejects an unexpected candidate version or tag', () => {
  const errors = inspectReleaseMetadata({
    manifest: manifest(), lockfile: lockfile(), candidateVersion: '0.2.0', releaseTag: 'v0.3.0',
  });
  assert.ok(errors.some((message) => message.includes('candidate version does not match')));
  assert.ok(errors.some((message) => message.includes('release tag does not match')));
});

test('package inspection permits production GUI assets but rejects release and development output', () => {
  const accepted = inspectPackageFiles(packageFiles());
  assert.deepEqual(accepted, []);
  const rejected = inspectPackageFiles([
    ...packageFiles(),
    { path: 'build/debug/private.json' },
    { path: 'build/ui/.env.production' },
    { path: 'dist/release-package.tgz' },
  ]);
  assert.ok(rejected.some((message) => message.includes('build/debug/private.json')));
  assert.ok(rejected.some((message) => message.includes('build/ui/.env.production')));
  assert.ok(rejected.some((message) => message.includes('dist/release-package.tgz')));
});

test('package inspection rejects traversal, secrets and development-only files', () => {
  const files = [...packageFiles(), { path: '../outside.txt' }, { path: '.env.production' }, { path: 'test/private.test.js' }];
  const errors = inspectPackageFiles(files);
  assert.ok(errors.some((message) => message.includes('unsafe path')));
  assert.ok(errors.some((message) => message.includes('forbidden')));
});

test('package inspection requires runtime assets and rejects an empty archive', () => {
  const files = packageFiles().filter((entry) => entry.path !== 'src/gui/dashboard.js');
  assert.ok(inspectPackageFiles(files).some((message) => message.includes('missing required runtime file')));
  assert.ok(inspectPackageFiles([]).some((message) => message.includes('did not return')));
});

test('release asset provenance requires a verified archive before attestation and publishing', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const releaseAssets = readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8');
  assert.ok(releaseAssets.includes('id-token: write'));
  assert.ok(releaseAssets.includes('attestations: write'));
  assert.ok(releaseAssets.indexOf('run: node scripts/verify-release-artifacts.js dist')
    < releaseAssets.indexOf('uses: actions/attest-build-provenance@977bb373ede98d70efdf65b84cb5f73e068dcc2a'));
  assert.ok(releaseAssets.indexOf('uses: actions/attest-build-provenance@977bb373ede98d70efdf65b84cb5f73e068dcc2a')
    < releaseAssets.indexOf('uses: softprops/action-gh-release@8a0cd651e5b2365bd640854a3fa5dfc70e4875f3'));
  assert.ok(releaseAssets.indexOf('npm run sign:artifacts -- dist')
    > releaseAssets.indexOf('run: node scripts/verify-release-artifacts.js dist'));
  assert.ok(releaseAssets.indexOf('FORGE_REQUIRE_ARTIFACT_SIGNATURES=true npm run verify:artifacts -- dist')
    < releaseAssets.indexOf('uses: actions/attest-build-provenance@977bb373ede98d70efdf65b84cb5f73e068dcc2a'));
});

test('tag-based publishing workflows are disabled unless the explicit release switch is true', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const npmPublish = readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8');
  const releaseAssets = readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8');
  const containerPublish = readFileSync(path.join(root, '.github/workflows/container-publish.yml'), 'utf8');
  assert.deepEqual(inspectReleaseWorkflowGuards({ npmPublish, releaseAssets, containerPublish }), []);
  assert.ok(releaseAssets.includes("prerelease: ${{ steps.verify-tag.outputs.github_prerelease == 'true' || github.ref_name == 'v0.0.1' }}"));
  assert.ok(releaseAssets.includes("make_latest: ${{ steps.verify-tag.outputs.github_prerelease != 'true' && github.ref_name != 'v0.0.1' }}"));
  const unpinnedInstallers = releaseAssets.replace(
    'node scripts/pin-release-installers.js release-assets "$FORGE_RELEASE_TAG"',
    'echo installers left on development',
  );
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish, releaseAssets: unpinnedInstallers, containerPublish })
    .some((message) => message.includes('exact verified release tag')));
  const unsafe = npmPublish.replace(
    "  publish:\n    needs: authorize-release\n    if: ${{ vars.FORGE_RELEASE_ENABLED == 'true' }}",
    "  publish:\n    needs: authorize-release\n    if: always()",
  );
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish: unsafe, releaseAssets, containerPublish })
    .some((message) => message.includes('must be gated at job level')));
  const missingBase = npmPublish.replace('FORGE_RELEASE_BASE_REF: refs/remotes/origin/main', 'FORGE_RELEASE_BASE_REF: refs/remotes/origin/development');
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish: missingBase, releaseAssets, containerPublish })
    .some((message) => message.includes('must fetch main and pin it as the release ancestry base.')));
  const shallowNpm = npmPublish.replace('fetch-depth: 0', 'fetch-depth: 1');
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish: shallowNpm, releaseAssets, containerPublish })
    .some((message) => message.includes('complete history and all tags')));
  const noTagFetch = releaseAssets.replace('git fetch --tags origin', 'echo no tag fetch');
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish, releaseAssets: noTagFetch, containerPublish })
    .some((message) => message.includes('complete history and all tags')));
  const unsigned = npmPublish.replace('node .forge-release-tools/scripts/verify-release-tag.js "$FORGE_RELEASE_TAG"', 'echo no tag verification');
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish: unsigned, releaseAssets, containerPublish })
    .some((message) => message.includes('must verify an annotated signed release tag')));
  const unsignedArtifacts = releaseAssets.replace('npm run sign:artifacts -- dist', 'echo no artifact signatures');
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish, releaseAssets: unsignedArtifacts, containerPublish })
    .some((message) => message.includes('detached ASCII-armored signatures')));
  const wrongNpmChannel = npmPublish.replaceAll('steps.verify-tag.outputs.npm_tag', 'steps.other.outputs.npm_tag');
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish: wrongNpmChannel, releaseAssets, containerPublish })
    .some((message) => message.includes('channel-specific dist-tag')));
  const overwritingExistingAssets = releaseAssets.replace('overwrite_files: false', 'overwrite_files: true');
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish, releaseAssets: overwritingExistingAssets, containerPublish })
    .some((message) => message.includes('preserve already-published same-name assets')));
  const unclassifiedRelease = releaseAssets.replace("prerelease: ${{ steps.verify-tag.outputs.github_prerelease == 'true' || github.ref_name == 'v0.0.1' }}", 'prerelease: false');
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish, releaseAssets: unclassifiedRelease, containerPublish })
    .some((message) => message.includes('classify prereleases')));
  const unclassifiedImage = containerPublish.replace('steps.verify-tag.outputs.container_tag', 'steps.other.outputs.container_tag');
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish, releaseAssets, containerPublish: unclassifiedImage })
    .some((message) => message.includes('verified release channel')));
  const unguardedContainer = containerPublish.replace(
    "if: github.ref == 'refs/heads/latest/development' || (github.ref_type == 'tag' && vars.FORGE_RELEASE_ENABLED == 'true')",
    'if: always()',
  );
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish, releaseAssets, containerPublish: unguardedContainer })
    .some((message) => message.includes('Versioned container publishing must be disabled')));
  const provenanceNotChecked = npmPublish.replace(
    'FORGE_PROVENANCE_SIGNER_WORKFLOW: .github/workflows/npm-publish.yml',
    'FORGE_PROVENANCE_SIGNER_WORKFLOW: .github/workflows/other.yml',
  );
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish: provenanceNotChecked, releaseAssets, containerPublish })
    .some((message) => message.includes('exact workflow identity')));
});

test('tag retries use the current main helper checkout for registry idempotency and PyPI environment checks', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const npmPublish = readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8');
  const pypiPublish = readFileSync(path.join(root, '.github/workflows/publish-pypi.yml'), 'utf8');
  const releaseAssets = readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8');
  const containerPublish = readFileSync(path.join(root, '.github/workflows/container-publish.yml'), 'utf8');
  assert.match(npmPublish, /path: \.forge-release-tools\n/);
  assert.match(npmPublish, /node \.forge-release-tools\/scripts\/check-registry-availability\.js --publication-guard/);
  assert.match(pypiPublish, /path: \.forge-release-tools\n/);
  assert.match(pypiPublish, /node \.forge-release-tools\/scripts\/verify-release-environment\.js/);
  assert.match(pypiPublish, /node \.forge-release-tools\/scripts\/verify-release-approvals\.js/);
  assert.match(npmPublish, /node \.forge-release-tools\/scripts\/verify-github-oidc\.js/);
  assert.match(npmPublish, /node \.forge-release-tools\/scripts\/support-windows\.js/);
  assert.match(releaseAssets, /node \.forge-release-tools\/scripts\/verify-release-tag\.js/);
  assert.match(releaseAssets, /node \.forge-release-tools\/scripts\/support-windows\.js/);
  assert.match(releaseAssets, /node \.forge-release-tools\/scripts\/verify-release-approvals\.js/);
  assert.match(containerPublish, /node \.forge-release-tools\/scripts\/promote-container-digest\.js/);
  assert.match(containerPublish, /node \.forge-release-tools\/scripts\/verify-release-tag\.js/);
  const dockerignore = readFileSync(path.join(root, '.dockerignore'), 'utf8');
  assert.ok(dockerignore.split(String.fromCharCode(10)).includes('.forge-release-tools'));
});

test('PyPI publication is gated, signed-tag and support-window verified, reviewer-protected and idempotent', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const workflow = readFileSync(path.join(root, '.github/workflows/publish-pypi.yml'), 'utf8');
  assert.deepEqual(inspectPypiPublishingWorkflow(workflow), []);
  assert.ok(inspectPypiPublishingWorkflow(workflow.replace('skip-existing: true', 'skip-existing: false'))
    .some((message) => message.includes('safely skip distribution files')));
  assert.ok(inspectPypiPublishingWorkflow(workflow.replace('node .forge-release-tools/scripts/verify-release-approvals.js', 'echo skipped approval'))
    .some((message) => message.includes('independent approval')));
  assert.ok(inspectPypiPublishingWorkflow(workflow.replaceAll("if: ${{ vars.FORGE_RELEASE_ENABLED == 'true' }}", 'if: always()'))
    .some((message) => message.includes('disabled unless FORGE_RELEASE_ENABLED')));
  assert.ok(inspectPypiPublishingWorkflow(workflow.replace("needs.pypi-version-check.outputs.already_published != 'true'", "needs.pypi-version-check.outputs.already_published == 'true'"))
    .some((message) => message.includes('build must run only for a new version')));
  assert.ok(inspectPypiPublishingWorkflow(workflow.replace('pypi-version-check:', 'registry-check:'))
    .some((message) => message.includes('version preflight/recheck')));
  assert.ok(inspectPypiPublishingWorkflow(workflow.replace('pypi-version-recheck:', 'registry-recheck:'))
    .some((message) => message.includes('version preflight/recheck')));
  const selfDependentRecheck = workflow.replace('  pypi-version-recheck:\n    needs: build', '  pypi-version-recheck:\n    needs: [build, pypi-version-recheck]');
  assert.ok(inspectPypiPublishingWorkflow(selfDependentRecheck)
    .some((message) => message.includes('version preflight/recheck')));
});

test('release publishers use the pinned repaired CI workflow when dispatching an existing tag', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const expected = 'uses: NetCore-Technologies/FORGE/.github/workflows/ci.yml@d2ddd83cdef57cc07620d4fbfe03d104709266bb';
  for (const file of ['release-assets.yml', 'npm-publish.yml', 'publish-pypi.yml']) {
    const workflow = readFileSync(path.join(root, '.github/workflows', file), 'utf8');
    assert.ok(workflow.includes(expected), file + ' must use the pinned release CI workflow');
  }
});

test('release workflows reject duplicate step-level with mappings', () => {
  const valid = [
    'jobs:',
    '  build:',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '        with:',
    '          fetch-depth: 0',
    '      - run: echo ok',
  ].join(String.fromCharCode(10));
  assert.deepEqual(inspectWorkflowStepInputBlocks(valid, 'fixture'), []);
  const malformed = valid.replace(
    '          fetch-depth: 0',
    '          fetch-depth: 0\n        with:\n          persist-credentials: false',
  );
  assert.ok(inspectWorkflowStepInputBlocks(malformed, 'fixture')
    .some((message) => message.includes('more than one with mapping')));
});

test('reusable CI concurrency is scoped to the calling workflow to prevent cross-publisher cancellation', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const workflow = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.match(workflow, /group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}/);
});

test('OCI release publication builds once by digest and promotes verified aliases afterwards', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const workflow = readFileSync(path.join(root, '.github/workflows/container-publish.yml'), 'utf8');
  const script = readFileSync(path.join(root, 'scripts/promote-container-digest.js'), 'utf8');
  assert.deepEqual(inspectContainerDigestPromotion({ workflow, script }), []);

  const directTagBuild = workflow.replace(
    '            type=sha,format=short,prefix=sha-',
    '            type=sha,format=short,prefix=sha-\n            type=ref,event=tag',
  );
  assert.ok(inspectContainerDigestPromotion({ workflow: directTagBuild, script })
    .some((message) => message.includes('immutable SHA tag first')));

  const noDigestOutput = workflow.replace('        id: build\n', '');
  assert.ok(inspectContainerDigestPromotion({ workflow: noDigestOutput, script })
    .some((message) => message.includes('expose its pushed multi-architecture manifest digest')));

  const wrongDigest = workflow.replace('steps.build.outputs.digest', 'steps.meta.outputs.digest');
  assert.ok(inspectContainerDigestPromotion({ workflow: wrongDigest, script })
    .some((message) => message.includes('exact digest')));

  const manifestStepStart = workflow.indexOf('      - name: Verify multi-platform manifest');
  const cosignStepStart = workflow.indexOf('      - name: Install Cosign', manifestStepStart);
  const missingManifestCheck = manifestStepStart < 0 || cosignStepStart < 0
    ? workflow
    : workflow.slice(0, manifestStepStart) + workflow.slice(cosignStepStart);
  assert.ok(inspectContainerDigestPromotion({ workflow: missingManifestCheck, script })
    .some((message) => message.includes('linux/amd64 and linux/arm64')));

  const wrongChannel = workflow.replace('steps.verify-tag.outputs.container_tag', 'steps.other.outputs.container_tag');
  assert.ok(inspectContainerDigestPromotion({ workflow: wrongChannel, script })
    .some((message) => message.includes('signed-tag channel')));

  const unsafePromoter = script.replaceAll("'imagetools', 'inspect'", "'imagetools', 'inspect-unsafe'");
  const overwritingPromoter = script.replace('if (existing.exists && tag === releaseTag)', 'if (false && existing.exists && tag === releaseTag)');
  assert.ok(inspectContainerDigestPromotion({ workflow, script: overwritingPromoter })
    .some((message) => message.includes('protect immutable version tags')));
  assert.ok(inspectContainerDigestPromotion({ workflow, script: unsafePromoter })
    .some((message) => message.includes('verify the source digest')));
});

test('release notes require a matching version and substantive populated sections', () => {
  const notes = releaseNotes();
  assert.deepEqual(inspectReleaseNotes(notes, '0.1.0'), []);
  assert.ok(inspectReleaseNotes(notes, '0.2.0').some((message) => message.includes('version-matched')));
  assert.ok(inspectReleaseNotes(notes.replace('- A meaningful GUI feature.', '- TODO: placeholder'), '0.1.0')
    .some((message) => message.includes('placeholder')));
  assert.ok(inspectReleaseNotes('## [0.1.0] - Unreleased\n\n### Added\n- one bullet only.\n', '0.1.0')
    .some((message) => message.includes('two populated sections')));
});

test('release candidate is blocked when versioned release notes are omitted', () => {
  const report = inspectReleaseCandidate({
    manifest: manifest(),
    lockfile: lockfile(),
    packlist: { files: packageFiles(), size: 12000, unpackedSize: 1400 },
    changelog: '# Changelog\n\n## [0.2.0] - Unreleased\n\n### Added\n- Different version notes.\n',
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((message) => message.includes('version-matched')));
});


test('npm trusted-publisher audit requires protected OIDC and rejects long-lived tokens', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8');
  assert.deepEqual(inspectNpmTrustedPublishingWorkflow(source), []);

  const missingOidc = source.replace('id-token: write', 'id-token: read');
  assert.ok(inspectNpmTrustedPublishingWorkflow(missingOidc)
    .some((message) => message.includes('id-token: write only inside the gated publish job')));

  const wrongRegistry = source.replace('registry-url: https://registry.npmjs.org', 'registry-url: https://registry.example.invalid');
  assert.ok(inspectNpmTrustedPublishingWorkflow(wrongRegistry)
    .some((message) => message.includes('official registry')));

  const tagEnvironment = '      FORGE_RELEASE_TAG: ${{ github.ref_name }}';
  const publishJobStart = source.indexOf('  publish:');
  const legacyToken = source.slice(0, publishJobStart) + source.slice(publishJobStart)
    .replace(tagEnvironment,
      tagEnvironment + String.fromCharCode(10) + '      NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}');
  assert.ok(inspectNpmTrustedPublishingWorkflow(legacyToken)
    .some((message) => message.includes('repository npm token secrets')));

  const missingAudienceCheck = source.replace('node .forge-release-tools/scripts/verify-github-oidc.js', 'echo skip-oidc-check');
  assert.ok(inspectNpmTrustedPublishingWorkflow(missingAudienceCheck)
    .some((message) => message.includes('before publication')));
  const wrongAudience = source.replace('FORGE_OIDC_AUDIENCE: npm:registry.npmjs.org', 'FORGE_OIDC_AUDIENCE: npm');
  assert.ok(inspectNpmTrustedPublishingWorkflow(wrongAudience)
    .some((message) => message.includes('pin the registry OIDC audience')));

  const directPublish = source.replace(
    'npm stage publish ./dist/*.tgz --access public --tag "${{ steps.verify-tag.outputs.npm_tag }}" --provenance',
    'npm publish dist/*.tgz --access public --tag "${{ steps.verify-tag.outputs.npm_tag }}" --provenance',
  );
  assert.ok(inspectNpmTrustedPublishingWorkflow(directPublish)
    .some((message) => message.includes('direct publishing and interactive stage approval')));
  const autoApprove = source.replace('npm stage publish ./dist/*.tgz', 'npm stage approve 12345');
  assert.ok(inspectNpmTrustedPublishingWorkflow(autoApprove)
    .some((message) => message.includes('before publication')));

  const noHumanApproval = source.replace(
    'awaiting maintainer approval in npm Staged Packages',
    'stage complete',
  );
  assert.ok(inspectNpmTrustedPublishingWorkflow(noHumanApproval)
    .some((message) => message.includes('final registry promotion requires human npm 2FA approval')));

  const noChannel = source.replace('steps.verify-tag.outputs.npm_tag', 'latest');
  assert.ok(inspectNpmTrustedPublishingWorkflow(noChannel)
    .some((message) => message.includes('prebuilt tarball with provenance and the verified release dist-tag')));
  const globallyGranted = source.replace('permissions:' + String.fromCharCode(10) + '  contents: read',
    'permissions:' + String.fromCharCode(10) + '  contents: read' + String.fromCharCode(10) + '  id-token: write');
  assert.ok(inspectNpmTrustedPublishingWorkflow(globallyGranted)
    .some((message) => message.includes('must not be granted globally')));
});

test('release artifact retention policy pins names, durations and fail-closed missing-file handling', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const load = (name) => readFileSync(path.join(root, '.github/workflows', name), 'utf8');
  const sources = {
    releaseReadiness: load('release-readiness.yml'),
    packagingValidation: load('packaging-validation.yml'),
    aptCandidate: load('apt-repository-candidate.yml'),
  };
  assert.deepEqual(inspectArtifactRetentionPolicy(sources), []);
  const excessiveRetention = sources.releaseReadiness.replace('retention-days: 14', 'retention-days: 90');
  assert.ok(inspectArtifactRetentionPolicy({ ...sources, releaseReadiness: excessiveRetention })
    .some((message) => message.includes('exactly 14 days')));
  const silentMissing = sources.packagingValidation.replace('if-no-files-found: error', 'if-no-files-found: warn');
  assert.ok(inspectArtifactRetentionPolicy({ ...sources, packagingValidation: silentMissing })
    .some((message) => message.includes('must fail when its artifact files are missing')));
  const renamed = sources.aptCandidate.replace('forge-apt-repository-candidate-', 'forge-apt-candidate-');
  assert.ok(inspectArtifactRetentionPolicy({ ...sources, aptCandidate: renamed })
    .some((message) => message.includes('artifact name must be exactly')));
  assert.ok(inspectArtifactRetentionPolicy({ ...sources, aptCandidate: '' })
    .some((message) => message.includes('workflow is missing')));
});

test('artifact retention parser recognises named GitHub Actions steps with uses and with blocks', () => {
  const release = [
    'jobs:',
    '  candidate:',
    '    steps:',
    '      - name: Preserve candidate for review',
    '        uses: actions/upload-artifact@v6',
    '        with:',
    '          name: forge-release-preflight-${{ steps.candidate-source.outputs.sha }}',
    '          path: |',
    '            dist/*.tgz',
    '          if-no-files-found: error',
    '          retention-days: 14',
  ].join(String.fromCharCode(10));
  const packaging = [
    'jobs:',
    '  validate:',
    '    steps:',
    '      - name: Preserve packages',
    '        uses: actions/upload-artifact@v6',
    '        with:',
    '          name: forge-deb-apt-validation-${{ github.sha }}',
    '          path: dist/**',
    '          if-no-files-found: error',
    '          retention-days: 7',
  ].join(String.fromCharCode(10));
  const apt = [
    'jobs:',
    '  apt:',
    '    steps:',
    '      - name: Preserve signed repository',
    '        uses: actions/upload-artifact@v6',
    '        with:',
    '          name: forge-apt-repository-candidate-${{ github.sha }}',
    '          path: dist/apt/**',
    '          if-no-files-found: error',
    '          retention-days: 14',
  ].join(String.fromCharCode(10));
  assert.deepEqual(inspectArtifactRetentionPolicy({
    releaseReadiness: release,
    packagingValidation: packaging,
    aptCandidate: apt,
  }), []);
  const duplicate = release.replace(
    '          retention-days: 14',
    '          retention-days: 14\n      - name: Duplicate upload\n        uses: actions/upload-artifact@v6\n        with:\n          name: duplicate\n          path: dist/**\n          if-no-files-found: error\n          retention-days: 14',
  );
  assert.ok(inspectArtifactRetentionPolicy({
    releaseReadiness: duplicate,
    packagingValidation: packaging,
    aptCandidate: apt,
  }).some((message) => message.includes('exactly one actions/upload-artifact step')));
});

test('APT repository candidate workflow is manual, read-only and artifact-only', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const workflow = readFileSync(path.join(root, '.github/workflows/apt-repository-candidate.yml'), 'utf8');
  assert.deepEqual(inspectAptCandidateWorkflow(workflow), []);
  assert.ok(inspectAptCandidateWorkflow(workflow.replace('contents: read', 'contents: write'))
    .some((message) => message.includes('must not publish')));
  assert.ok(inspectAptCandidateWorkflow(workflow.replace('actions/upload-artifact', 'actions/deploy-pages'))
    .some((message) => message.includes('must not publish')));
});


test('package size budget accepts a measured pack below compressed, unpacked and per-file ceilings', () => {
  const report = inspectPackageBudget({
    size: 90_000,
    unpackedSize: 12_000,
    files: [{ path: 'bin/forge.js', size: 7000 }, { path: 'README.md', size: 5000 }],
  });
  assert.deepEqual(report, []);
});

test('package size budget rejects packed, unpacked and individual file regressions', () => {
  const limits = { maxFiles: 3, maxPackedBytes: 1000, maxUnpackedBytes: 3000, maxFileBytes: 1500 };
  const report = inspectPackageBudget({
    size: 1001,
    unpackedSize: 3001,
    files: [{ path: 'bin/forge.js', size: 2000 }, { path: 'README.md', size: 1001 }],
  }, limits);
  assert.ok(report.some((message) => message.includes('packed size')));
  assert.ok(report.some((message) => message.includes('unpacked size')));
  assert.ok(report.some((message) => message.includes('per-file budget')));
});

test('package size budget rejects missing measurements, inconsistent totals and too many files', () => {
  assert.ok(inspectPackageBudget({ files: packageFiles() }).some((message) => message.includes('valid packed package size')));
  const report = inspectPackageBudget({
    size: 1000,
    unpackedSize: 999,
    files: [{ path: 'one.js', size: 100 }, { path: 'two.js', size: 100 }, { path: 'three.js', size: 100 }],
  }, { maxFiles: 2, maxPackedBytes: 2000, maxUnpackedBytes: 2000, maxFileBytes: 1000 });
  assert.ok(report.some((message) => message.includes('budget is 2')));
  assert.ok(report.some((message) => message.includes('does not match the sum')));
});

test('registry availability workflow is manual-only and requires an explicit candidate version', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = readFileSync(path.join(root, '.github/workflows/release-readiness.yml'), 'utf8');
  assert.deepEqual(inspectRegistryAvailabilityWorkflow(source), []);
  assert.ok(inspectRegistryAvailabilityWorkflow(source.replace(
    "github.event_name == 'workflow_dispatch' && inputs.candidate_version != ''",
    'always()',
  )).some((message) => message.includes('manually dispatched')));
  assert.ok(inspectRegistryAvailabilityWorkflow(source.replace(
    'inputs.candidate_version !=',
    'inputs.unchecked_candidate !=',
  )).some((message) => message.includes('explicit candidate version')));
});

test('protected release workflows require the matching environment audit and a manual read-only check', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const npmPublish = readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8');
  const releaseAssets = readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8');
  const manualAudit = readFileSync(path.join(root, '.github/workflows/release-environment-audit.yml'), 'utf8');
  assert.deepEqual(inspectProtectedReleaseWorkflows({ npmPublish, releaseAssets, manualAudit }), []);
  const publisherStartForAudit = npmPublish.indexOf('  publish:');
  const missingAudit = npmPublish.slice(0, publisherStartForAudit)
    + npmPublish.slice(publisherStartForAudit).replace('node .forge-release-tools/scripts/verify-release-environment.js', 'echo skipped');
  const publishStart = npmPublish.indexOf('  publish:');
  const missingApprovalEvidenceStep = npmPublish.slice(0, publishStart)
    + npmPublish.slice(publishStart).replace('node .forge-release-tools/scripts/verify-release-approvals.js', 'echo skipped-approval-check');
  const missingTwoPersonAuthorizationJob = npmPublish.replace('  authorize-release:', '  authorize-release-disabled:');
  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish: missingTwoPersonAuthorizationJob, releaseAssets, manualAudit })
    .some((message) => message.includes('two-person authorization job is missing')));
  const singleEnvironmentApproval = npmPublish.replace('FORGE_REQUIRED_APPROVAL_ENVIRONMENTS: npm,release', 'FORGE_REQUIRED_APPROVAL_ENVIRONMENTS: npm');
  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish: singleEnvironmentApproval, releaseAssets, manualAudit })
    .some((message) => message.includes('distinct approvals in both')));
  const missingDependency = releaseAssets.replace('    needs: [authorize-npm, quality-gates]\n', '');
  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish, releaseAssets: missingDependency, manualAudit })
    .some((message) => message.includes('must depend on the first protected environment')));
  const bypassedApproval = releaseAssets.replace(
    '    needs: [authorize-npm, quality-gates]',
    '    needs: [quality-gates]',
  );
  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish, releaseAssets: bypassedApproval, manualAudit })
    .some((message) => message.includes('must depend on the first protected environment')));

  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish: missingApprovalEvidenceStep, releaseAssets, manualAudit })
    .some((message) => message.includes('approved reviewer evidence')));

  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish: missingAudit, releaseAssets, manualAudit })
    .some((message) => message.includes('environment audit must run before its publishing action')));
  const wrongEnvironment = releaseAssets.replace('      name: release', '      name: staging');
  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish, releaseAssets: wrongEnvironment, manualAudit })
    .some((message) => message.includes('protected GitHub environment')));
  const manualCanPublish = manualAudit + String.fromCharCode(10) + 'npm publish dist/*.tgz';
  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish, releaseAssets, manualAudit: manualCanPublish })
    .some((message) => message.includes('must never publish')));
});


test('two-person release approval waits for both protected environments in sequence', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const npmPublish = readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8');
  const releaseAssets = readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8');
  const manualAudit = readFileSync(path.join(root, '.github/workflows/release-environment-audit.yml'), 'utf8');
  assert.deepEqual(inspectProtectedReleaseWorkflows({ npmPublish, releaseAssets, manualAudit }), []);

  const firstAuthorization = npmPublish.slice(
    npmPublish.indexOf('  authorize-release:'),
    npmPublish.indexOf('  publish:'),
  );
  assert.match(firstAuthorization, /GITHUB_ACTOR_ID: \$\{\{ github\.actor_id \}\}/);
  assert.doesNotMatch(firstAuthorization, /FORGE_REQUIRED_APPROVAL_ENVIRONMENTS:/);

  const finalPublisher = npmPublish.slice(npmPublish.indexOf('  publish:'));
  assert.match(finalPublisher, /FORGE_REQUIRED_APPROVAL_ENVIRONMENTS: npm,release/);
  assert.match(finalPublisher, /GITHUB_ACTOR_ID: \$\{\{ github\.actor_id \}\}/);

  const earlyTwoEnvironmentCheck = npmPublish.replace(
    'FORGE_RELEASE_ENVIRONMENT: release\n      GITHUB_ACTOR_ID:',
    'FORGE_RELEASE_ENVIRONMENT: release\n      FORGE_REQUIRED_APPROVAL_ENVIRONMENTS: npm,release\n      GITHUB_ACTOR_ID:',
  );
  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish: earlyTwoEnvironmentCheck, releaseAssets, manualAudit })
    .some((message) => message.includes('first authorization job')));

  const releaseJobStart = releaseAssets.indexOf('  release:');
  const missingActor = releaseAssets.slice(0, releaseJobStart) + releaseAssets.slice(releaseJobStart)
    .replace('GITHUB_ACTOR_ID: \u0024{{ github.actor_id }}', 'GITHUB_ACTOR: \u0024{{ github.actor }}');
  assert.ok(inspectProtectedReleaseWorkflows({ npmPublish, releaseAssets: missingActor, manualAudit })
    .some((message) => message.includes('identify the release-triggering actor')));
});


test('release freeze windows are checked before authorization and every release publication path', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const freezeScript = readFileSync(path.join(root, 'scripts/release-freeze.js'), 'utf8');
  const npmPublish = readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8');
  const releaseAssets = readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8');
  const releaseReadiness = readFileSync(path.join(root, '.github/workflows/release-readiness.yml'), 'utf8');
  const containerPublish = readFileSync(path.join(root, '.github/workflows/container-publish.yml'), 'utf8');
  assert.deepEqual(inspectReleaseFreezeWorkflows({
    freezeScript, npmPublish, releaseAssets, releaseReadiness, containerPublish,
  }), []);

  const missingFreeze = npmPublish.replace('node .forge-release-tools/scripts/release-freeze.js', 'echo skipped-freeze');
  assert.ok(inspectReleaseFreezeWorkflows({
    freezeScript, npmPublish: missingFreeze, releaseAssets, releaseReadiness, containerPublish,
  }).some((message) => message.includes('release-freeze-check')));

  const missingReadinessVariable = releaseReadiness.replace(
    'FORGE_RELEASE_FREEZE_WINDOWS: ${{ vars.FORGE_RELEASE_FREEZE_WINDOWS }}',
    'FORGE_RELEASE_FREEZE_WINDOWS: []',
  );
  assert.ok(inspectReleaseFreezeWorkflows({
    freezeScript, npmPublish, releaseAssets,
    releaseReadiness: missingReadinessVariable, containerPublish,
  }).some((message) => message.toLowerCase().includes('candidate readiness')));

  const lateContainerCheck = containerPublish.replace(
    'node .forge-release-tools/scripts/release-freeze.js',
    'echo skipped-freeze',
  );
  assert.ok(inspectReleaseFreezeWorkflows({
    freezeScript, npmPublish, releaseAssets, releaseReadiness,
    containerPublish: lateContainerCheck,
  }).some((message) => message.toLowerCase().includes('versioned container publication')));
});


test('scheduled release preparation targets current development source and never publishes', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const workflow = readFileSync(path.join(root, '.github/workflows/release-readiness.yml'), 'utf8');
  assert.deepEqual(inspectScheduledReleasePreparationWorkflow(workflow), []);

  const unscheduled = workflow.replace("    - cron: '23 4 * * 1'\n", '');
  assert.ok(inspectScheduledReleasePreparationWorkflow(unscheduled)
    .some((message) => message.includes('weekly Monday')));

  const wrongRef = workflow.replace(
    "ref: ${{ github.event_name == 'schedule' && 'latest/development' || github.sha }}",
    "ref: ${{ github.sha }}",
  );
  assert.ok(inspectScheduledReleasePreparationWorkflow(wrongRef)
    .some((message) => message.includes('latest development branch')));

  const wrongArtifactSource = workflow.replace(
    'forge-release-preflight-${{ steps.candidate-source.outputs.sha }}',
    'forge-release-preflight-${{ github.sha }}',
  );
  assert.ok(inspectScheduledReleasePreparationWorkflow(wrongArtifactSource)
    .some((message) => message.includes('name its review artifact with the exact prepared source commit')));

  const publishing = workflow + '\n      - run: npm publish dist/*.tgz\n';
  assert.ok(inspectScheduledReleasePreparationWorkflow(publishing)
    .some((message) => message.includes('must not perform publishing action')));
});

test('candidate promotion record is created and verified before the review artifact upload', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const promotionScript = readFileSync(path.join(root, 'scripts/release-promotion.js'), 'utf8');
  const workflow = readFileSync(path.join(root, '.github/workflows/release-readiness.yml'), 'utf8');
  const packageManifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.deepEqual(inspectCandidatePromotionWorkflow({
    promotionScript, workflow, packageScripts: packageManifest.scripts,
  }), []);

  const missingCreate = workflow.replace(
    'npm run release:record -- create dist dist-promotion-record.json',
    'echo skipped-create',
  );
  assert.ok(inspectCandidatePromotionWorkflow({
    promotionScript, workflow: missingCreate, packageScripts: packageManifest.scripts,
  }).some((message) => message.includes('created and independently verified')));

  const wrongSource = workflow.replace(
    'FORGE_CANDIDATE_SOURCE_SHA: ${{ steps.candidate-source.outputs.sha }}',
    'FORGE_CANDIDATE_SOURCE_SHA: ${{ github.sha }}',
  );
  assert.ok(inspectCandidatePromotionWorkflow({
    promotionScript, workflow: wrongSource, packageScripts: packageManifest.scripts,
  }).some((message) => message.includes('actual prepared source commit')));

  const missingSidecar = workflow.replace('            dist-promotion-record.json\n', '');
  assert.ok(inspectCandidatePromotionWorkflow({
    promotionScript, workflow: missingSidecar, packageScripts: packageManifest.scripts,
  }).some((message) => message.includes('include the independently verified promotion record')));
});


test('signed rollback manifest is registry-verified and attached to GitHub Release assets without executing recovery', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rollbackScript = readFileSync(path.join(root, 'scripts/release-rollback.js'), 'utf8');
  const workflow = readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8');
  const packageManifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.deepEqual(inspectReleaseRollbackWorkflow({
    rollbackScript, releaseAssets: workflow, packageScripts: packageManifest.scripts,
  }), []);

  const missingRegistryRead = workflow.replace('      packages: read', '      packages: none');
  assert.ok(inspectReleaseRollbackWorkflow({
    rollbackScript, releaseAssets: missingRegistryRead, packageScripts: packageManifest.scripts,
  }).some((message) => message.includes('scoped read-only GHCR access')));

  const missingSignature = workflow.replace('--armor --detach-sign --output release-rollback-manifest.json.asc', '--output ignored.asc');
  assert.ok(inspectReleaseRollbackWorkflow({
    rollbackScript, releaseAssets: missingSignature, packageScripts: packageManifest.scripts,
  }).some((message) => message.includes('generated and registry-verified')));

  const missingAsset = workflow.replace('            release-rollback-manifest.json.asc\n', '');
  assert.ok(inspectReleaseRollbackWorkflow({
    rollbackScript, releaseAssets: missingAsset, packageScripts: packageManifest.scripts,
  }).some((message) => message.includes('include the rollback manifest and its detached signature')));

  const accidentalExecution = workflow + '\n      - run: docker buildx imagetools create --tag latest image\n';
  assert.ok(inspectReleaseRollbackWorkflow({
    rollbackScript, releaseAssets: accidentalExecution, packageScripts: packageManifest.scripts,
  }).some((message) => message.includes('must never execute recovery')));
});


test('previous-version restoration runbook requires signed evidence, npm channel and immutable OCI recovery', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const guide = readFileSync(path.join(root, 'docs/ROLLBACK.md'), 'utf8');
  assert.deepEqual(inspectPreviousVersionRestorationGuide(guide), []);

  const missingSignature = guide.replace('gpg --status-fd=1 --verify', 'gpg --verify');
  assert.ok(inspectPreviousVersionRestorationGuide(missingSignature)
    .some((message) => message.includes('gpg --status-fd=1 --verify')));

  const missingDigest = guide.replaceAll(
    'ghcr.io/netcore-technologies/forge@sha256:PREVIOUS_MANIFEST_DIGEST',
    'ghcr.io/netcore-technologies/forge:latest',
  );
  assert.ok(inspectPreviousVersionRestorationGuide(missingDigest)
    .some((message) => message.includes('ghcr.io/netcore-technologies/forge@sha256:PREVIOUS_MANIFEST_DIGEST')));

  const noStageWarning = guide.replace('Staged Packages', 'Pending uploads');
  assert.ok(inspectPreviousVersionRestorationGuide(noStageWarning)
    .some((message) => message.includes('Staged Packages')));

  const noStopConditions = guide.replace('Stop and escalate rather than improvising', 'Continue cautiously');
  assert.ok(inspectPreviousVersionRestorationGuide(noStopConditions)
    .some((message) => message.includes('explicit stop conditions')));

  const unbalancedFences = guide + '\n```bash\n';
  assert.ok(inspectPreviousVersionRestorationGuide(unbalancedFences)
    .some((message) => message.includes('unbalanced shell or inspection code blocks')));
  const automaticUnpublish = guide + '\nRun npm unpublish @netcore-technologies/forge@1.2.3 immediately.\n';
  assert.ok(inspectPreviousVersionRestorationGuide(automaticUnpublish)
    .some((message) => message.includes('must not unpublish packages')));
});


test('release support windows are verified against the signed tag in all publication workflows', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const supportScript = readFileSync(path.join(root, 'scripts/support-windows.js'), 'utf8');
  const supportRegistry = readFileSync(path.join(root, 'support/registry.json'), 'utf8');
  const packageManifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const npmPublish = readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8');
  const releaseAssets = readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8');
  const containerPublish = readFileSync(path.join(root, '.github/workflows/container-publish.yml'), 'utf8');
  const pypiPublish = readFileSync(path.join(root, '.github/workflows/publish-pypi.yml'), 'utf8');
  const input = {
    supportScript, supportRegistry, packageScripts: packageManifest.scripts,
    packageVersion: packageManifest.version, npmPublish, releaseAssets, containerPublish, pypiPublish,
  };
  assert.deepEqual(inspectReleaseSupportWorkflows(input), []);

  const noNpmGate = npmPublish.replace(
    'node .forge-release-tools/scripts/support-windows.js --verify-release --tag "$FORGE_RELEASE_TAG" --signer "$FORGE_RELEASE_SIGNING_FINGERPRINT"',
    'echo skipped-support-window',
  );
  assert.ok(inspectReleaseSupportWorkflows({ ...input, npmPublish: noNpmGate })
    .some((message) => message.includes('npm must verify the approved support record')));

  const noPypiGate = pypiPublish.replaceAll('node .forge-release-tools/scripts/support-windows.js --verify-release --tag "$FORGE_RELEASE_TAG" --signer "$FORGE_RELEASE_SIGNING_FINGERPRINT"', 'echo skipped-support-window');
  assert.ok(inspectReleaseSupportWorkflows({ ...input, pypiPublish: noPypiGate })
    .some((message) => message.includes('PyPI must verify the approved support record')));

  const wrongTag = releaseAssets.replace('--tag "$FORGE_RELEASE_TAG"', '--tag "v0.0.0"');
  assert.ok(inspectReleaseSupportWorkflows({ ...input, releaseAssets: wrongTag })
    .some((message) => message.includes('GitHub Release must verify the approved support record')));

  const supportStepMarker = '      - name: Verify the approved support window for the signed release';
  const supportStepIndex = containerPublish.indexOf(supportStepMarker);
  const branchGate = containerPublish.slice(0, supportStepIndex)
    + containerPublish.slice(supportStepIndex).replace("if: github.ref_type == 'tag'", 'if: always()');
  assert.ok(inspectReleaseSupportWorkflows({ ...input, containerPublish: branchGate })
    .some((message) => message.includes('OCI support gate must run only for versioned tag images')));

  const otherFingerprint = 'FORGE_RELEASE_SIGNING_FINGERPRINT: ' + '$' + '{{ vars.OTHER_FINGERPRINT }}';
  const signerStepMarker = '      - name: Verify the approved support window for the signed release';
  const signerStepIndex = npmPublish.indexOf(signerStepMarker);
  const wrongSigner = npmPublish.slice(0, signerStepIndex)
    + npmPublish.slice(signerStepIndex).replace(
      'FORGE_RELEASE_SIGNING_FINGERPRINT: ' + '$' + '{{ vars.FORGE_RELEASE_SIGNING_FINGERPRINT }}',
      otherFingerprint,
    );
  assert.ok(inspectReleaseSupportWorkflows({ ...input, npmPublish: wrongSigner })
    .some((message) => message.includes('pinned release signer')));
});
