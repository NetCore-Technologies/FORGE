import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.js';

function fixture() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'forge-export-cli-'));
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({
    name: 'forge-export-cli-fixture',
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

test('forge export plan and trace produce portable JSON, CSV and JUnit files', async () => {
  const f = fixture();
  try {
    let code = await main([
      'export', 'plan', '.', '--profile', 'quick', '--timeout', '30',
      '--concurrency', '2', '--only', 'node:test',
      '--output', '.forge/exports/plan.json',
    ], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0, f.err.value);
    const planPath = path.join(f.cwd, '.forge', 'exports', 'plan.json');
    assert.equal(existsSync(planPath), true);
    const plan = JSON.parse(readFileSync(planPath, 'utf8'));
    assert.equal(plan.type, 'forge.execution-plan');
    assert.equal(plan.concurrency, 2);
    assert.deepEqual(plan.checks.map((check) => check.name), ['node:test']);

    f.out.value = '';
    code = await main([
      'engine', 'run', '.', '--profile', 'quick', '--timeout', '30', '--only', 'node:test', '--json',
    ], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0, f.err.value);
    const execution = JSON.parse(f.out.value.trim());
    assert.equal(execution.status, 'passed');
    assert.ok(execution.traceId);

    f.out.value = '';
    code = await main([
      'export', 'trace', execution.traceId, '.', '--format', 'csv',
      '--output', '.forge/exports/result.csv',
    ], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0, f.err.value);
    const csv = readFileSync(path.join(f.cwd, '.forge', 'exports', 'result.csv'), 'utf8');
    assert.match(csv, /traceId,check,status/);
    assert.match(csv, /node:test/);

    f.out.value = '';
    code = await main([
      'export', 'trace', execution.traceId, '.', '--format', 'junit',
    ], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0, f.err.value);
    assert.match(f.out.value, /<testsuite/);
    assert.match(f.out.value, /<testcase/);
  } finally {
    f.cleanup();
  }
});

test('forge export rejects unsupported formats and incomplete arguments', async () => {
  const f = fixture();
  try {
    let code = await main(['export', 'plan', '--format', 'yaml'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 2);
    assert.match(f.err.value, /only --format json/);
    f.err.value = '';
    code = await main(['export', 'plan', '--timeout', '0'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 2);
    assert.match(f.err.value, /--timeout must be between 1 and 1800/);
    f.err.value = '';
    code = await main(['export', 'trace', 'bad-id'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 2);
    assert.match(f.err.value, /UUID/);
  } finally {
    f.cleanup();
  }
});
