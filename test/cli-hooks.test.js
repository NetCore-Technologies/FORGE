import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.js';

function fixture() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'forge-cli-hooks-'));
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({
    name: 'forge-cli-hooks-fixture',
    version: '1.0.0',
    scripts: {
      prepare: 'node -e "require(\'node:fs\').writeFileSync(\'pre.marker\',\'ready\')"',
      test: 'node -e "const fs=require(\'node:fs\');process.exit(fs.existsSync(\'pre.marker\')?0:1)"',
      cleanup: 'node -e "require(\'node:fs\').writeFileSync(\'post.marker\',\'done\')"',
    },
    forge: { hooks: { preVerification: ['prepare'], postVerification: ['cleanup'] } },
  }));
  const out = { value: '' };
  const err = { value: '' };
  const io = {
    stdout: { write: (value) => { out.value += String(value); } },
    stderr: { write: (value) => { err.value += String(value); } },
  };
  return { cwd, out, err, io, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}

test('forge verify dry-run previews declared hooks without executing them', async () => {
  const f = fixture();
  try {
    const code = await main(['verify', '.', '--profile', 'quick', '--dry-run', '--json'], {
      cwd: f.cwd, ...f.io,
    });
    assert.equal(code, 0, f.err.value);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.hooks.preVerification[0].scriptName, 'prepare');
    assert.equal(result.hooks.postVerification[0].scriptName, 'cleanup');
    assert.equal(existsSync(path.join(f.cwd, 'pre.marker')), false);
    assert.equal(existsSync(path.join(f.cwd, 'post.marker')), false);
  } finally {
    f.cleanup();
  }
});

test('forge verify executes pre hooks, discovered checks and post hooks in order', async () => {
  const f = fixture();
  try {
    const code = await main(['verify', '.', '--profile', 'quick', '--timeout', '30', '--json'], {
      cwd: f.cwd, ...f.io,
    });
    assert.equal(code, 0, f.err.value);
    const result = JSON.parse(f.out.value.trim());
    assert.equal(result.status, 'passed');
    assert.deepEqual(result.checks.map((check) => check.name), [
      'hook:preVerification:prepare',
      'node:test',
      'hook:postVerification:cleanup',
    ]);
    assert.ok(result.checks.every((check) => check.status === 'passed'));
    assert.equal(readFileSync(path.join(f.cwd, 'pre.marker'), 'utf8'), 'ready');
    assert.equal(readFileSync(path.join(f.cwd, 'post.marker'), 'utf8'), 'done');
  } finally {
    f.cleanup();
  }
});
