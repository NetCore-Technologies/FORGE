import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-deployment-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-gui-deployment-fixture', version: '1.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withServer(projectRoot, callback) {
  const server = createGuiServer(projectRoot, {
    stateDirectory: path.join(projectRoot, '.forge-deployment-auth'),
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    const setup = await fetch(origin + '/api/auth/setup', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'forge-deploy-owner',
        displayName: 'FORGE Deploy Owner',
        password: 'forge-deployment-owner-password',
        confirmPassword: 'forge-deployment-owner-password',
        settings: { workspacePath: projectRoot },
      }),
    });
    assert.equal(setup.status, 201);
    const cookie = String(setup.headers.get('set-cookie') || '').split(';', 1)[0];
    const request = (url, options = {}) => fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Cookie: cookie },
    });
    await callback({ origin, request });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('deployment API separates local candidate checks from protected public publication gates', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const anonymous = await fetch(origin + '/api/deployment/candidate-plan');
      assert.equal(anonymous.status, 401);

      const localPlanResponse = await request(origin + '/api/deployment/candidate-plan');
      assert.equal(localPlanResponse.status, 200);
      const localPlan = await localPlanResponse.json();
      assert.equal(localPlan.mode, 'local-candidate');
      assert.equal(localPlan.publishPerformed, false);
      assert.equal(localPlan.ready, false);
      assert.ok(localPlan.checks.some((item) => item.id === 'verification' && item.status === 'blocked'));
      assert.ok(localPlan.publishGates.some((item) => item.id === 'apt-key'));

      const publicPlanResponse = await request(origin + '/api/deployment/plan');
      assert.equal(publicPlanResponse.status, 200);
      const publicPlan = await publicPlanResponse.json();
      assert.equal(publicPlan.mode, 'preflight-only');
      assert.equal(publicPlan.publishPerformed, false);
      assert.ok(publicPlan.checks.some((item) => item.id === 'lockfile'
        && item.label === 'Dependency lockfile integrity'));
      assert.deepEqual(publicPlan.targets.map((target) => target.id), ['npm', 'debian', 'oci', 'apt']);
      for (const target of publicPlan.targets) {
        assert.equal(target.mode, 'preflight-only');
        assert.equal(target.publishPerformed, false);
        assert.equal(target.humanApprovalRequired, true);
        assert.equal(target.gateCount, target.gates.length);
        assert.ok(target.gates.some((gate) => gate.id === 'lockfile'));
      }

      const history = await request(origin + '/api/deployment/candidates');
      assert.deepEqual((await history.json()).candidates, []);

      const unconfirmed = await request(origin + '/api/deployment/build', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(unconfirmed.status, 400);
      assert.match((await unconfirmed.json()).error, /confirmation/i);

      const unsupported = await request(origin + '/api/deployment/build', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true, command: 'curl attacker.example' }),
      });
      assert.equal(unsupported.status, 400);
      assert.match((await unsupported.json()).error, /unsupported candidate build option/i);

      const blocked = await request(origin + '/api/deployment/build', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true, includeDebian: false }),
      });
      assert.equal(blocked.status, 400);
      assert.match((await blocked.json()).error, /verification|evaluation/i);
      const after = await request(origin + '/api/deployment/candidates');
      assert.deepEqual((await after.json()).candidates, []);
    });
  } finally {
    f.cleanup();
  }
});


test('deployment API returns durable local candidate verification history after reload', async () => {
  const f = fixture();
  try {
    const candidateId = 'a18d92a7-4c2a-4f19-8e7b-30a3b6a991ac';
    const outputDirectory = 'dist/candidates/1.2.3-test-' + candidateId.slice(0, 8);
    const directory = path.join(f.root, outputDirectory);
    mkdirSync(directory, { recursive: true });
    const artifactName = 'forge-1.2.3.tgz';
    writeFileSync(path.join(directory, artifactName), 'candidate bytes');
    const artifact = {
      name: artifactName,
      format: 'npm-tarball',
      sizeBytes: Buffer.byteLength('candidate bytes'),
      sha256: 'a'.repeat(64),
    };
    writeFileSync(path.join(directory, 'candidate.json'), JSON.stringify({
      schemaVersion: 1,
      mode: 'local-candidate',
      candidateId,
      generatedAt: '2026-11-29T10:00:00.000Z',
      outputDirectory,
      package: { name: 'forge', version: '1.2.3' },
      source: { commit: 'b'.repeat(40), branch: 'latest/development' },
      signed: false,
      publishPerformed: false,
      artifacts: [artifact],
    }));
    const verification = {
      schemaVersion: 1,
      candidateId,
      checkedAt: '2026-11-29T10:05:00.000Z',
      valid: false,
      signed: false,
      publishPerformed: false,
      artifactCount: 1,
      checks: [
        { id: 'candidate-manifest', status: 'passed', detail: 'Candidate identity is consistent.' },
        { id: 'artifact:forge-1.2.3.tgz', status: 'failed', detail: 'Artifact digest does not match.' },
      ],
    };
    writeFileSync(path.join(directory, 'verification-1764410700000-a18d92a7-4c2a-4f19-8e7b-30a3b6a991ac.json'), JSON.stringify(verification));

    await withServer(f.root, async ({ origin, request }) => {
      const response = await request(origin + '/api/deployment/candidates');
      assert.equal(response.status, 200);
      const { candidates } = await response.json();
      assert.equal(candidates.length, 1);
      assert.equal(candidates[0].candidateId, candidateId);
      assert.equal(candidates[0].lastVerification.valid, false);
      assert.equal(candidates[0].verificationHistory.length, 1);
      assert.deepEqual(
        candidates[0].lastVerification.checks.map((check) => check.status),
        ['passed', 'failed'],
      );
    });
  } finally {
    f.cleanup();
  }
});
