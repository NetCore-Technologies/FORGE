import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.js';

function fixture() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'forge-cli-approval-'));
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({
    name: 'forge-cli-approval-fixture',
    version: '1.0.0',
    scripts: {
      test: 'node -e "require(\'node:fs\').writeFileSync(\'verification-ran.marker\',\'yes\')"',
    },
    forge: { verification: { requireApproval: true } },
  }));
  const out = { value: '' };
  const err = { value: '' };
  const io = {
    stdout: { write: (value) => { out.value += String(value); } },
    stderr: { write: (value) => { err.value += String(value); } },
  };
  return { cwd, out, err, io, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}

test('forge verify permits plan review but blocks execution without manual approval', async () => {
  const f = fixture();
  try {
    let code = await main(['verify', '.', '--profile', 'quick', '--dry-run', '--json'], {
      cwd: f.cwd, ...f.io,
    });
    assert.equal(code, 0, f.err.value);
    const plan = JSON.parse(f.out.value.trim());
    assert.equal(plan.dryRun, true);
    assert.equal(plan.approvalRequired, true);
    assert.equal(existsSync(path.join(f.cwd, 'verification-ran.marker')), false);

    f.out.value = '';
    f.err.value = '';
    code = await main(['verify', '.', '--profile', 'quick', '--json'], {
      cwd: f.cwd, ...f.io,
    });
    assert.equal(code, 2);
    assert.match(f.err.value, /requires manual approval/);
    assert.equal(existsSync(path.join(f.cwd, 'verification-ran.marker')), false);
  } finally {
    f.cleanup();
  }
});

test('forge verify --approve executes the reviewed plan and stores approval attribution', async () => {
  const f = fixture();
  try {
    const code = await main(['verify', '.', '--profile', 'quick', '--approve', '--json'], {
      cwd: f.cwd, ...f.io,
    });
    assert.equal(code, 0, f.err.value);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.status, 'passed');
    assert.equal(result.approval.method, 'cli-flag');
    assert.ok(result.approval.actor);
    assert.equal(result.approval.scope, 'verification-run');
    assert.equal(readFileSync(path.join(f.cwd, 'verification-ran.marker'), 'utf8'), 'yes');
    const evidence = JSON.parse(readFileSync(path.join(f.cwd, '.forge', 'events.jsonl'), 'utf8').trim());
    assert.equal(evidence.approval.actor, result.approval.actor);
    assert.equal(evidence.approval.method, 'cli-flag');
  } finally {
    f.cleanup();
  }
});

test('forge engine run also requires an explicit receipt for protected workspaces', async () => {
  const f = fixture();
  try {
    let code = await main(['engine', 'run', '--json'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 2);
    assert.match(f.err.value, /requires an explicit manual approval/);
    f.out.value = '';
    f.err.value = '';
    code = await main(['engine', 'run', '--approve', '--json'], { cwd: f.cwd, ...f.io });
    assert.equal(code, 0, f.err.value);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.approval.method, 'cli-flag');
    assert.equal(result.status, 'passed');
  } finally {
    f.cleanup();
  }
});
