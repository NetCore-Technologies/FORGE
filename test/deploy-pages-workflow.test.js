import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflow = readFileSync(path.join(root, '.github/workflows/deploy-pages.yml'), 'utf8');

test('privileged Pages deployment executes trusted main-branch workflow code', () => {
  assert.match(workflow, /actions\/checkout@[^\n]+\n\s+with:\n\s+ref: main/);
  assert.doesNotMatch(workflow, /ref:\s*\$\{\{\s*github\.event\.workflow_run\.head_sha/);
  assert.match(workflow, /FORGE_RELEASE_SOURCE_SHA: \$\{\{ github\.event_name == 'workflow_run' && github\.event\.workflow_run\.head_sha/);
  assert.match(workflow, /git merge-base --is-ancestor "\$release_commit" refs\/remotes\/origin\/main/);
});

test('APT private signing credentials are scoped to the archive signing step', () => {
  const deployEnvironment = workflow.match(/jobs:\s*\ndeploy:[\s\S]*?\n    steps:/)?.[0] || '';
  assert.doesNotMatch(deployEnvironment, /FORGE_APT_SIGNING_PRIVATE_KEY:\s*\$\{\{\s*secrets\./);
  assert.doesNotMatch(deployEnvironment, /FORGE_APT_SIGNING_PASSPHRASE:\s*\$\{\{\s*secrets\./);
  assert.match(workflow, /- name: Build and sign the public APT repository\n        env:\n          FORGE_APT_SIGNING_PRIVATE_KEY:/);
});

test('ordinary pushes and disabled release runs finish as explicit deployment no-ops', () => {
  assert.match(workflow, /on:\n  push:\n    branches: \[main, 'latest\/development'\]/);
  assert.match(workflow, /skip-deployment:\n    if: \$\{\{ github\.event_name == 'push'/);
  assert.match(workflow, /No deployment is performed for branch pushes or while release\/APT publication is disabled/);
  assert.equal((workflow.match(/^      FORGE_RELEASE_TAG:/gm) || []).length, 1);
  assert.equal((workflow.match(/^      FORGE_RELEASE_SIGNING_PUBLIC_KEY:/gm) || []).length, 1);
  assert.equal((workflow.match(/^      FORGE_RELEASE_SIGNING_FINGERPRINT:/gm) || []).length, 1);
  assert.match(workflow, /deploy:\n    if: .*\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n      actions: read\n      pages: write\n      id-token: write/);
  assert.doesNotMatch(workflow.slice(0, workflow.indexOf('jobs:')), /pages: write|id-token: write/);
});
