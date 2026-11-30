import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectPackageFiles, inspectReleaseCandidate, inspectReleaseMetadata, inspectReleaseWorkflowGuards } from '../scripts/check-release.js';

function manifest() {
  return {
    name: '@netcore-technologies/forge',
    version: '0.1.0',
    engines: { node: '>=22.14.0' },
    publishConfig: { access: 'public' },
    bin: { forge: './bin/forge.js' },
    files: ['bin/', 'src/', 'README.md', 'LICENSE'],
    scripts: { prepack: 'npm run check' },
  };
}
function lockfile() {
  return { name: '@netcore-technologies/forge', version: '0.1.0', lockfileVersion: 3 };
}
function packageFiles() {
  return [
    'package.json', 'README.md', 'LICENSE', 'bin/forge.js', 'src/cli.js', 'src/gui.js',
    'src/verify.js', 'src/policy.js', 'src/replay.js', 'src/evidence.js',
    'src/gui/index.html', 'src/gui/dashboard.js', 'src/gui/dashboard.css',
  ].map((file) => ({ path: file, size: 100 }));
}

test('release preflight accepts matching package metadata and runtime files', () => {
  const report = inspectReleaseCandidate({
    manifest: manifest(), lockfile: lockfile(), packlist: { files: packageFiles() },
    candidateVersion: '0.1.0', releaseTag: 'v0.1.0',
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.errors, []);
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

test('tag-based publishing workflows are disabled unless the explicit release switch is true', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const npmPublish = readFileSync(path.join(root, '.github/workflows/npm-publish.yml'), 'utf8');
  const releaseAssets = readFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'utf8');
  assert.deepEqual(inspectReleaseWorkflowGuards({ npmPublish, releaseAssets }), []);
  const unsafe = npmPublish.replace(
    "    if: ${{ vars.FORGE_RELEASE_ENABLED == 'true' }}",
    '    if: always()',
  );
  assert.ok(inspectReleaseWorkflowGuards({ npmPublish: unsafe, releaseAssets })
    .some((message) => message.includes('must be gated at job level')));
});
