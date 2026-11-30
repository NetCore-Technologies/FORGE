import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createPromotionRecord,
  inspectPromotionRecord,
  verifyPromotionRecord,
  writePromotionRecord,
} from '../scripts/release-promotion.js';

const PACKAGE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

function cloneRecord(value) {
  return JSON.parse(JSON.stringify(value));
}

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-promotion-'));
  const directory = path.join(root, 'dist');
  mkdirSync(directory, { mode: 0o700 });
  const archiveName = 'netcore-technologies-forge-' + PACKAGE_VERSION + '.tgz';
  const archive = Buffer.from('deterministic forge release candidate archive');
  const sbom = Buffer.from(JSON.stringify({
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: 'FORGE promotion test SBOM',
    documentNamespace: 'https://example.invalid/spdx/forge-promotion-test',
    creationInfo: { creators: ['Tool: npm'] },
    packages: [{ name: '@netcore-technologies/forge', versionInfo: PACKAGE_VERSION, SPDXID: 'SPDXRef-Package' }],
  }));
  const sbomName = 'forge.spdx.json';
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  writeFileSync(path.join(directory, archiveName), archive);
  writeFileSync(path.join(directory, sbomName), sbom);
  writeFileSync(path.join(directory, 'SHA256SUMS'), [
    digest(archive) + '  ' + archiveName,
    digest(sbom) + '  ' + sbomName,
    '',
  ].join('\n'));
  const metadata = {
    directory,
    repository: 'NetCore-Technologies/FORGE',
    sourceRef: 'refs/heads/latest/development',
    sourceCommit: 'a'.repeat(40),
    workflowPath: '.github/workflows/release-readiness.yml',
    runId: '123456789',
    runAttempt: 1,
    runUrl: 'https://github.com/NetCore-Technologies/FORGE/actions/runs/123456789',
    preparedAt: '2026-11-28T12:00:00.000Z',
    packageName: '@netcore-technologies/forge',
    packageVersion: PACKAGE_VERSION,
  };
  return {
    root, directory, archiveName, archive, sbom, metadata,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('candidate promotion record binds package, source commit, workflow run and artifact digests', () => {
  const f = fixture();
  try {
    const record = createPromotionRecord(f.metadata);
    assert.deepEqual(inspectPromotionRecord(record), []);
    assert.equal(record.recordId, record.recordDigest.slice(0, 24));
    assert.equal(record.candidate.source.commit, 'a'.repeat(40));
    assert.equal(record.candidate.preparation.workflowPath, '.github/workflows/release-readiness.yml');
    assert.equal(record.promotion.toStage, 'candidate-review');
    assert.equal(record.promotion.status, 'awaiting-human-review');
    assert.equal(record.promotion.approvalCount, 0);
    assert.equal(record.promotion.published, false);
    assert.deepEqual(record.artifacts.map((item) => item.role).sort(), ['checksum-manifest', 'package', 'sbom']);
  } finally {
    f.cleanup();
  }
});

test('promotion record writes exclusively and verifies the corresponding candidate artifacts', () => {
  const f = fixture();
  try {
    const record = createPromotionRecord(f.metadata);
    const recordPath = path.join(f.root, 'promotion-record.json');
    assert.equal(writePromotionRecord(recordPath, record), recordPath);
    const report = verifyPromotionRecord({
      directory: f.directory,
      recordPath,
      expectedRepository: 'NetCore-Technologies/FORGE',
    });
    assert.equal(report.ok, true, report.errors.join(' '));
    assert.equal(report.verified.length, 3);
    assert.throws(() => writePromotionRecord(recordPath, record), /EEXIST|already exists/);
  } finally {
    f.cleanup();
  }
});

test('promotion record rejects changed artifact bytes and a different repository', () => {
  const f = fixture();
  try {
    const record = createPromotionRecord(f.metadata);
    const recordPath = path.join(f.root, 'promotion-record.json');
    writePromotionRecord(recordPath, record);
    writeFileSync(path.join(f.directory, f.archiveName), 'changed bytes');
    const changed = verifyPromotionRecord({ directory: f.directory, recordPath });
    assert.equal(changed.ok, false);
    assert.ok(changed.errors.some((message) => message.includes('checksum mismatch')
      || message.includes('does not match the promotion record')));

    writeFileSync(path.join(f.directory, f.archiveName), f.archive);
    const wrongRepository = verifyPromotionRecord({
      directory: f.directory,
      recordPath,
      expectedRepository: 'someone-else/FORGE',
    });
    assert.ok(wrongRepository.errors.some((message) => message.includes('different repository')));
  } finally {
    f.cleanup();
  }
});

test('promotion record rejects edited fields, unsafe artifact names and approval claims', () => {
  const f = fixture();
  try {
    const record = createPromotionRecord(f.metadata);
    const edited = cloneRecord(record);
    edited.candidate.source.commit = 'b'.repeat(40);
    assert.ok(inspectPromotionRecord(edited).some((message) => message.includes('digest')));

    const unsafe = cloneRecord(record);
    unsafe.artifacts[0].name = '../outside.tgz';
    assert.ok(inspectPromotionRecord(unsafe).some((message) => message.includes('invalid artifact entry')));

    const premature = cloneRecord(record);
    premature.promotion.status = 'approved';
    premature.promotion.approvalCount = 2;
    assert.ok(inspectPromotionRecord(premature).some((message) => message.includes('awaiting human review')));
  } finally {
    f.cleanup();
  }
});

test('promotion record rejects incomplete or invalid artifact bundles and unsafe record files', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.directory, 'extra.txt'), 'unexpected');
    assert.throws(() => createPromotionRecord(f.metadata), /invalid candidate artifact bundle/);
    rmSync(path.join(f.directory, 'extra.txt'));

    const record = createPromotionRecord(f.metadata);
    const outside = path.join(f.root, 'outside.json');
    writeFileSync(outside, JSON.stringify(record));
    const link = path.join(f.root, 'promotion-link.json');
    symlinkSync(outside, link);
    const report = verifyPromotionRecord({ directory: f.directory, recordPath: link });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((message) => message.includes('non-symlink')));
  } finally {
    f.cleanup();
  }
});

test('promotion record requires valid repository, source ref, commit and workflow metadata', () => {
  const f = fixture();
  try {
    const invalid = createPromotionRecord({
      ...f.metadata,
      repository: 'invalid repository',
    });
    assert.fail('Expected invalid metadata to throw: ' + JSON.stringify(invalid));
  } catch (cause) {
    assert.match(cause.message, /owner\/repository pair/);
  } finally {
    f.cleanup();
  }
});

test('promotion record CLI creates and independently verifies a candidate record', () => {
  const f = fixture();
  try {
    const script = new URL('../scripts/release-promotion.js', import.meta.url);
    const result = spawnSync(process.execPath, [
      fileURLToPath(script), 'create', f.directory, path.join(f.root, 'promotion-record.json'),
    ], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_REPOSITORY: f.metadata.repository,
        GITHUB_RUN_ID: f.metadata.runId,
        GITHUB_RUN_ATTEMPT: String(f.metadata.runAttempt),
        FORGE_CANDIDATE_SOURCE_SHA: f.metadata.sourceCommit,
        FORGE_CANDIDATE_SOURCE_REF: f.metadata.sourceRef,
        FORGE_CANDIDATE_WORKFLOW_PATH: f.metadata.workflowPath,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /awaiting human review/);
    const record = JSON.parse(readFileSync(path.join(f.root, 'promotion-record.json'), 'utf8'));
    assert.equal(record.candidate.source.commit, f.metadata.sourceCommit);
    assert.equal(verifyPromotionRecord({
      directory: f.directory,
      recordPath: path.join(f.root, 'promotion-record.json'),
    }).ok, true);
  } finally {
    f.cleanup();
  }
});


test('promotion record CLI refuses to place its sidecar inside the verified artifact bundle', () => {
  const f = fixture();
  try {
    const script = fileURLToPath(new URL('../scripts/release-promotion.js', import.meta.url));
    const result = spawnSync(process.execPath, [
      script, 'create', f.directory, path.join(f.directory, 'promotion-record.json'),
    ], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_REPOSITORY: f.metadata.repository,
        FORGE_CANDIDATE_SOURCE_SHA: f.metadata.sourceCommit,
        FORGE_CANDIDATE_SOURCE_REF: f.metadata.sourceRef,
        FORGE_CANDIDATE_WORKFLOW_PATH: f.metadata.workflowPath,
      },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /stored outside the verified artifact bundle/);
    assert.equal(existsSync(path.join(f.directory, 'promotion-record.json')), false);
  } finally {
    f.cleanup();
  }
});

test('promotion record inspection handles missing source fields without throwing', () => {
  const f = fixture();
  try {
    const record = createPromotionRecord(f.metadata);
    const malformed = cloneRecord(record);
    delete malformed.candidate.source.commit;
    assert.ok(inspectPromotionRecord(malformed).some((message) => message.includes('full 40- or 64-character')));
  } finally {
    f.cleanup();
  }
});
