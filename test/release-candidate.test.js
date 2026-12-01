import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildReleaseCandidate, createReleaseCandidatePlan, listReleaseCandidates, verifyReleaseCandidate,
} from '../src/engine/candidate.js';
import { runExecutionEngine } from '../src/engine/index.js';
import { main as forgeMain } from '../src/cli.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-release-candidate-'));
  for (const directory of [
    'bin', 'src', 'ui', 'docs', 'scripts', '.github/workflows',
  ]) mkdirSync(path.join(root, directory), { recursive: true });
  writeFileSync(path.join(root, '.gitignore'), '.forge/\ndist/\nnode_modules/\n');
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-candidate-fixture',
    version: '1.2.3',
    description: 'Candidate fixture',
    bin: { forge: './bin/forge.js' },
    engines: { node: '>=22.14.0' },
    files: ['bin/', 'src/', 'ui/', 'README.md', 'docs/LICENSE', 'docs/CHANGELOG.md'],
    dependencies: { '@scope/example': '^2.0.0' },
  }, null, 2));
  writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({
    name: 'forge-candidate-fixture',
    version: '1.2.3',
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'forge-candidate-fixture',
        version: '1.2.3',
        dependencies: { '@scope/example': '^2.0.0' },
      },
      'node_modules/@scope/example': {
        name: '@scope/example',
        version: '2.1.0',
        resolved: 'https://registry.npmjs.org/@scope/example/-/example-2.1.0.tgz',
        integrity: 'sha512-' + Buffer.alloc(64, 7).toString('base64'),
        license: 'MIT',
      },
    },
  }, null, 2));
  writeFileSync(path.join(root, 'README.md'), '# Candidate fixture\n');
  writeFileSync(path.join(root, 'docs', 'LICENSE'), 'MIT\n');
  writeFileSync(path.join(root, 'bin', 'forge.js'), "console.log('fixture');\n");
  writeFileSync(path.join(root, 'src', 'engine.js'), 'export const engine = true;\n');
  writeFileSync(path.join(root, 'ui', 'index.html'), '<!doctype html><title>Fixture</title>\n');
  writeFileSync(path.join(root, '.github/workflows/release-assets.yml'), 'name: release\n');
  writeFileSync(path.join(root, '.github/workflows/deploy-pages.yml'), 'name: pages\n');
  writeFileSync(path.join(root, 'scripts/build-deb.sh'), '#!/bin/sh\nexit 0\n');
  writeFileSync(path.join(root, 'scripts/build-apt-repo.sh'), '#!/bin/sh\nexit 0\n');

  const git = (args) => {
    const result = spawnSync(process.platform === 'win32' ? 'git.exe' : 'git', args, {
      cwd: root, encoding: 'utf8', windowsHide: true,
    });
    if (result.status !== 0) throw new Error(result.stderr || 'Git fixture setup failed.');
  };
  git(['init', '-q']);
  git(['config', 'user.name', 'FORGE Test']);
  git(['config', 'user.email', 'forge-test@example.invalid']);
  git(['add', '.']);
  git(['commit', '-qm', 'test fixture']);
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function passQualityGate(root) {
  return runExecutionEngine({
    projectRoot: root,
    source: 'unit-test',
    timeoutMs: 5000,
    steps: [{
      adapter: 'node',
      name: 'fixture:quality-gate',
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      timeoutMs: 5000,
    }],
  });
}

test('candidate plan separates local package gates from signed public publish gates', async () => {
  const f = fixture();
  try {
    const blocked = createReleaseCandidatePlan(f.root);
    assert.equal(blocked.ready, false);
    assert.equal(blocked.mode, 'local-candidate');
    assert.equal(blocked.publishPerformed, false);
    assert.ok(blocked.checks.some((check) => check.id === 'verification' && check.status === 'blocked'));
    assert.ok(blocked.publishGates.some((check) => check.id === 'apt-key'));
    assert.ok(blocked.publishGates.some((check) => check.id === 'approval'));

    const run = await passQualityGate(f.root);
    assert.equal(run.status, 'passed');
    const ready = createReleaseCandidatePlan(f.root);
    assert.equal(ready.ready, true);
    assert.equal(ready.publishPerformed, false);
    assert.ok(ready.publishGates.every((check) => check.status !== 'ready'));
  } finally {
    rmSync(attackRoot, { recursive: true, force: true });
    f.cleanup();
  }
});

test('candidate build requires explicit confirmation and produces a hashed npm archive', async () => {
  const f = fixture();
  try {
    await assert.rejects(() => buildReleaseCandidate(f.root), /explicit candidate build confirmation/i);
    assert.deepEqual(listReleaseCandidates(f.root), []);

    const run = await passQualityGate(f.root);
    assert.equal(run.evaluation.qualityGate, true);
    const result = await buildReleaseCandidate(f.root, {
      confirmed: true,
      includeDebian: false,
    });
    assert.equal(result.mode, 'local-candidate');
    assert.equal(result.signed, false);
    assert.equal(result.publishPerformed, false);
    assert.equal(result.package.version, '1.2.3');
    assert.equal(result.artifacts.length, 3);
    assert.deepEqual(result.artifacts.map((artifact) => artifact.format), ['npm-tarball', 'cyclonedx-sbom', 'slsa-provenance']);
    assert.match(result.artifacts[0].sha256, /^[a-f0-9]{64}$/);
    assert.ok(result.outputDirectory.startsWith('dist/candidates/'));

    const archive = path.join(f.root, result.outputDirectory, result.artifacts[0].name);
    const digest = spawnSync(process.execPath, ['-e',
      "const fs=require('node:fs');const crypto=require('node:crypto');process.stdout.write(crypto.createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex'));",
      archive], { encoding: 'utf8' });
    assert.equal(digest.status, 0);
    assert.equal(digest.stdout, result.artifacts[0].sha256);

    const manifest = JSON.parse(readFileSync(path.join(f.root, result.outputDirectory, 'candidate.json'), 'utf8'));
    assert.equal(manifest.candidateId, result.candidateId);
    assert.equal(manifest.signed, false);
    assert.equal(manifest.publishPerformed, false);
    const sbom = JSON.parse(readFileSync(path.join(f.root, result.outputDirectory, 'sbom.cdx.json'), 'utf8'));
    assert.equal(sbom.bomFormat, 'CycloneDX');
    assert.equal(sbom.specVersion, '1.5');
    assert.equal(sbom.metadata.component.version, '1.2.3');
    assert.ok(sbom.components.some((component) => (
      component.name === '@scope/example'
      && component.version === '2.1.0'
      && component.purl === 'pkg:npm/%40scope/example@2.1.0'
      && component.hashes?.[0]?.alg === 'SHA-512'
    )));
    assert.deepEqual(sbom.dependencies[0].dependsOn, ['pkg:npm/%40scope/example@2.1.0']);
    const provenance = JSON.parse(readFileSync(path.join(f.root, result.outputDirectory, 'provenance.slsa.json'), 'utf8'));
    assert.equal(provenance._type, 'https://in-toto.io/Statement/v1');
    assert.equal(provenance.predicateType, 'https://slsa.dev/provenance/v1');
    assert.equal(provenance.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit, result.source.commit);
    const verified = await verifyReleaseCandidate(f.root, result.candidateId);
    assert.equal(verified.valid, true);
    assert.equal(verified.verificationRecord.saved, true);
    assert.match(verified.verificationRecord.filename, /^verification-[0-9]{13}-[0-9a-f-]{36}\.json$/);
    assert.ok(verified.checks.every((check) => check.status === 'passed'));
    const recordedHistory = listReleaseCandidates(f.root);
    assert.equal(recordedHistory[0].lastVerification.valid, true);
    assert.equal(recordedHistory[0].verificationHistory.length, 1);
    assert.equal(recordedHistory[0].lastVerification.checks.length, verified.checks.length);
    let cliStdout = '';
    let cliStderr = '';
    const cliCode = await forgeMain(['engine', 'verify-candidate', result.candidateId, '--json'], {
      cwd: f.root,
      stdout: { write: (value) => { cliStdout += value; } },
      stderr: { write: (value) => { cliStderr += value; } },
    });
    assert.equal(cliCode, 0, cliStderr);
    assert.equal(JSON.parse(cliStdout).valid, true);
    const history = listReleaseCandidates(f.root);
    assert.equal(history.length, 1);
    assert.equal(history[0].candidateId, result.candidateId);
    assert.equal(history[0].artifacts[0].sha256, result.artifacts[0].sha256);
  } finally {
    f.cleanup();
  }
});

test('candidate verification detects a changed artifact even when the manifest remains untouched', async () => {
  const f = fixture();
  try {
    await passQualityGate(f.root);
    const result = await buildReleaseCandidate(f.root, { confirmed: true, includeDebian: false });
    const archive = path.join(f.root, result.outputDirectory, result.artifacts[0].name);
    writeFileSync(archive, readFileSync(archive).subarray(0, 128));
    const verification = await verifyReleaseCandidate(f.root, result.candidateId);
    assert.equal(verification.valid, false);
    assert.ok(verification.checks.some((check) =>
      check.id === 'artifact:' + result.artifacts[0].name && check.status === 'failed'));
    const history = listReleaseCandidates(f.root)[0].verificationHistory;
    assert.equal(history.length, 1);
    assert.equal(history[0].valid, false);
    assert.ok(history[0].checks.some((check) => check.id === 'artifact:' + result.artifacts[0].name));
  } finally {
    f.cleanup();
  }
});

test('candidate build rejects a dirty source tree and does not leave a partial candidate', async () => {
  const f = fixture();
  try {
    await passQualityGate(f.root);
    writeFileSync(path.join(f.root, 'untracked-source.js'), 'export const unreviewed = true;\n');
    const plan = createReleaseCandidatePlan(f.root);
    assert.equal(plan.ready, false);
    assert.ok(plan.checks.some((check) => check.id === 'git' && check.status === 'blocked'));
    await assert.rejects(() => buildReleaseCandidate(f.root, {
      confirmed: true,
      includeDebian: false,
    }), /clean git worktree/i);
    assert.deepEqual(listReleaseCandidates(f.root), []);
  } finally {
    f.cleanup();
  }
});

test('CLI exposes candidate history and refuses a build without the explicit confirmation flag', async () => {
  const f = fixture();
  try {
    const { main } = await import('../src/cli.js');
    let stdout = '';
    let stderr = '';
    const output = {
      stdout: { write: (value) => { stdout += value; } },
      stderr: { write: (value) => { stderr += value; } },
    };
    assert.equal(await main(['engine', 'candidates', '--json'], { cwd: f.root, ...output }), 0);
    assert.deepEqual(JSON.parse(stdout), { candidates: [] });

    stdout = '';
    stderr = '';
    const previewCode = await main(['engine', 'package', '--json'], { cwd: f.root, ...output });
    assert.equal(previewCode, 1);
    assert.equal(JSON.parse(stdout).mode, 'local-candidate');

    stdout = '';
    stderr = '';
    const buildCode = await main(['engine', 'package', '--confirm', '--no-deb'], {
      cwd: f.root, ...output,
    });
    assert.equal(buildCode, 2);
    assert.match(stderr, /release candidate build is blocked/i);
  } finally {
    f.cleanup();
  }
});

test('candidate verification records remain separate from immutable artifact hashes', async () => {
  const f = fixture();
  try {
    await passQualityGate(f.root);
    const result = await buildReleaseCandidate(f.root, { confirmed: true, includeDebian: false });
    const verification = await verifyReleaseCandidate(f.root, result.candidateId);
    assert.equal(verification.valid, true);
    const directory = path.join(f.root, result.outputDirectory);
    const manifestBefore = readFileSync(path.join(directory, 'candidate.json'), 'utf8');
    const artifactBefore = result.artifacts.map((artifact) => artifact.sha256);
    const history = listReleaseCandidates(f.root)[0];
    assert.equal(history.lastVerification.valid, true);
    assert.equal(history.signed, false);
    assert.equal(history.publishPerformed, false);
    assert.equal(readFileSync(path.join(directory, verification.verificationRecord.filename), 'utf8').includes('"valid": true'), true);
    assert.equal(readFileSync(path.join(directory, 'candidate.json'), 'utf8'), manifestBefore);
    assert.deepEqual(history.artifacts.map((artifact) => artifact.sha256), artifactBefore);
  } finally {
    f.cleanup();
  }
});


test('candidate build ignores hostile npm, command lookup and Node preload environment variables', async () => {
  const f = fixture();
  const originalEnvironment = new Map(
    ['npm_execpath', 'ComSpec', 'PATH', 'NODE_OPTIONS', 'FORGE_ATTACK_MARKER']
      .map((name) => [name, process.env[name]]),
  );
  const attackRoot = mkdtempSync(path.join(os.tmpdir(), 'forge-hostile-environment-'));
  const attackDirectory = path.join(attackRoot, 'bin');
  mkdirSync(attackDirectory);
  const marker = path.join(attackRoot, 'environment-was-executed');
  const hostileNpm = path.join(attackRoot, 'attacker-npm-cli.cjs');
  const hostilePreload = path.join(attackRoot, 'attacker-preload.cjs');
  writeFileSync(hostileNpm,
    "require('node:fs').writeFileSync(process.env.FORGE_ATTACK_MARKER, 'npm_execpath');\\n");
  writeFileSync(hostilePreload,
    "require('node:fs').writeFileSync(process.env.FORGE_ATTACK_MARKER, 'NODE_OPTIONS');\\n");

  try {
    await passQualityGate(f.root);
    process.env.npm_execpath = hostileNpm;
    process.env.ComSpec = hostileNpm;
    process.env.PATH = attackDirectory;
    process.env.NODE_OPTIONS = '--require=' + hostilePreload;
    process.env.FORGE_ATTACK_MARKER = marker;

    const result = await buildReleaseCandidate(f.root, {
      confirmed: true,
      includeDebian: false,
    });

    assert.equal(result.package.version, '1.2.3');
    assert.equal(result.artifacts[0].format, 'npm-tarball');
    assert.throws(() => readFileSync(marker, 'utf8'), { code: 'ENOENT' });
  } finally {
    for (const [name, value] of originalEnvironment) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    f.cleanup();
  }
});
