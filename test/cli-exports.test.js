import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.js';
import { runExecutionEngine } from '../src/engine/index.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-export-cli-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-export-fixture',
    version: '1.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
  }));
  const out = { value: '' };
  const err = { value: '' };
  const io = {
    stdout: { write: (value) => { out.value += String(value); } },
    stderr: { write: (value) => { err.value += String(value); } },
  };
  return { root, out, err, io, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('forge export plan writes deterministic plan JSON and supports atomic file output', async () => {
  const f = fixture();
  try {
    let code = await main(['export', 'plan', '--profile', 'quick', '--concurrency', '3'], {
      cwd: f.root, ...f.io,
    });
    assert.equal(code, 0);
    const plan = JSON.parse(f.out.value);
    assert.equal(plan.type, 'forge.execution-plan');
    assert.equal(plan.profile, 'quick');
    assert.equal(plan.concurrency, 3);
    assert.ok(plan.checks.some((check) => check.name === 'node:test'));

    f.out.value = '';
    code = await main(['export', 'plan', '--profile', 'quick', '--output', 'plan.json'], {
      cwd: f.root, ...f.io,
    });
    assert.equal(code, 0);
    const written = JSON.parse(readFileSync(path.join(f.root, 'plan.json'), 'utf8'));
    assert.equal(written.type, 'forge.execution-plan');
    assert.match(f.out.value, /Exported forge-execution-plan\.json/);
  } finally {
    f.cleanup();
  }
});

test('forge export trace supports redacted JSON, CSV and JUnit output', async () => {
  const f = fixture();
  try {
    const result = await runExecutionEngine({
      projectRoot: f.root,
      source: 'export-test',
      concurrency: 2,
      steps: [{
        adapter: 'node',
        name: 'fixture:check',
        command: process.execPath,
        args: ['-e', 'process.exit(0)'],
        timeoutMs: 5000,
      }],
    });
    assert.equal(result.status, 'passed');

    let code = await main(['export', 'trace', result.traceId], { cwd: f.root, ...f.io });
    assert.equal(code, 0);
    const json = JSON.parse(f.out.value);
    assert.equal(json.type, 'forge.execution-result');
    assert.equal(json.traceId, result.traceId);
    assert.equal(json.checks[0].name, 'fixture:check');

    f.out.value = '';
    code = await main(['export', 'trace', result.traceId, '--format', 'csv'], {
      cwd: f.root, ...f.io,
    });
    assert.equal(code, 0);
    assert.match(f.out.value, /traceId,check,status/);
    assert.match(f.out.value, new RegExp(result.traceId));

    f.out.value = '';
    code = await main(['export', 'trace', result.traceId, '--format', 'junit'], {
      cwd: f.root, ...f.io,
    });
    assert.equal(code, 0);
    assert.match(f.out.value, /<testsuite name="FORGE execution"/);
    assert.match(f.out.value, /<testcase classname="FORGE" name="fixture:check"/);
  } finally {
    f.cleanup();
  }
});
