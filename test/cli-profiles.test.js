import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.js';

function fixture() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'forge-profile-cli-'));
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({
    name: 'forge-profile-cli-fixture',
    version: '1.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
  }));
  const out = { value: '' };
  const err = { value: '' };
  const io = {
    stdout: { write: (value) => { out.value += String(value); } },
    stderr: { write: (value) => { err.value += String(value); } },
  };
  return { cwd, out, err, io, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}

test('forge profiles CLI saves lists runs and deletes reusable execution packs', async () => {
  const f = fixture();
  try {
    let code = await main([
      'profiles', 'save', 'pre-merge',
      '--profile', 'quick',
      '--timeout', '30',
      '--concurrency', '2',
      '--only', 'node:test',
      '--description', 'Fast project test',
      '--json',
    ], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0);
    const saved = JSON.parse(f.out.value.trim()).profile;
    assert.equal(saved.name, 'pre-merge');
    assert.deepEqual(saved.only, ['node:test']);
    assert.equal(saved.timeoutSeconds, 30);
    assert.equal(saved.concurrency, 2);

    f.out.value = '';
    code = await main(['profiles', 'list', '.', '--json'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0);
    assert.equal(JSON.parse(f.out.value.trim()).profiles.length, 1);

    f.out.value = '';
    code = await main(['profiles', 'run', 'pre-merge', '--json'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0);
    const run = JSON.parse(f.out.value.trim());
    assert.equal(run.profile.name, 'pre-merge');
    assert.equal(run.execution.status, 'passed');
    assert.equal(run.execution.evaluation.qualityGate, true);
    assert.ok(run.execution.traceId);
    assert.equal(run.execution.concurrency, 2);

    f.out.value = '';
    code = await main(['profiles', 'delete', 'pre-merge', '--json'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0);
    assert.deepEqual(JSON.parse(f.out.value.trim()), { deleted: true, name: 'pre-merge' });
    assert.deepEqual(JSON.parse(readFileSync(path.join(f.cwd, '.forge', 'profiles.json'), 'utf8')).profiles, []);
  } finally {
    f.cleanup();
  }
});

test('forge profiles CLI refuses a saved check that was never discovered', async () => {
  const f = fixture();
  try {
    const code = await main([
      'profiles', 'save', 'invalid',
      '--profile', 'quick', '--only', 'shell:arbitrary',
    ], { cwd: f.cwd, ...f.io });
    assert.equal(code, 2);
    assert.match(f.err.value, /not in the inferred plan|no longer available/);
  } finally {
    f.cleanup();
  }
});
