import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverVerificationHooks } from '../src/hooks.js';
import { runVerificationLifecycleAsync } from '../src/lifecycle.js';

function fixture(manifest = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-hooks-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-hooks-fixture',
    version: '1.0.0',
    scripts: {},
    ...manifest,
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('hook discovery resolves only declared package scripts into safe process steps', () => {
  const f = fixture({
    packageManager: 'npm@10.9.0',
    scripts: {
      prepare: 'node -e "process.exit(0)"',
      cleanup: 'node -e "process.exit(0)"',
    },
    forge: {
      hooks: {
        preVerification: ['prepare'],
        postVerification: ['cleanup'],
      },
    },
  });
  try {
    const hooks = discoverVerificationHooks(f.root, { timeoutSeconds: 45 });
    assert.equal(hooks.total, 2);
    assert.equal(hooks.preVerification[0].name, 'hook:preVerification:prepare');
    assert.equal(hooks.preVerification[0].command, process.platform === 'win32' ? 'npm.cmd' : 'npm');
    assert.deepEqual(hooks.preVerification[0].args, ['run', 'prepare']);
    assert.equal(hooks.preVerification[0].timeoutMs, 45_000);
    assert.equal(hooks.preVerification[0].retryBudget, 0);
    assert.equal(hooks.postVerification[0].name, 'hook:postVerification:cleanup');
  } finally {
    f.cleanup();
  }
});

test('hook discovery fails closed for missing scripts, bad names and malformed hook configuration', () => {
  for (const hooks of [
    { preVerification: ['missing'] },
    { preVerification: ['../outside'] },
    { preVerification: ['prepare', 'prepare'] },
    { preVerification: 'prepare' },
    { postVerification: Array.from({ length: 9 }, (_, index) => 'hook-' + index) },
  ]) {
    const scripts = {
      prepare: 'node -e "process.exit(0)"',
      ...Object.fromEntries(Array.from({ length: 9 }, (_, index) => ['hook-' + index, 'node -e "process.exit(0)"'])),
    };
    const f = fixture({ scripts, forge: { hooks } });
    try {
      assert.throws(() => discoverVerificationHooks(f.root));
    } finally {
      f.cleanup();
    }
  }
  const f = fixture({ forge: { hooks: [] } });
  try {
    assert.throws(() => discoverVerificationHooks(f.root), /must be an object/);
  } finally {
    f.cleanup();
  }
});

test('pre hooks run before discovered checks and post hooks run after them', async () => {
  const f = fixture({
    scripts: {
      prepare: 'node -e "require(\'node:fs\').writeFileSync(\'pre.marker\', \'ready\')"',
      cleanup: 'node -e "require(\'node:fs\').writeFileSync(\'post.marker\', \'done\')"',
    },
    forge: { hooks: { preVerification: ['prepare'], postVerification: ['cleanup'] } },
  });
  try {
    const events = [];
    const result = await runVerificationLifecycleAsync([{
      adapter: 'node',
      name: 'fixture:check',
      command: process.execPath,
      args: ['-e', 'const fs=require("node:fs");process.exit(fs.existsSync("pre.marker")?0:1)'],
      timeoutMs: 10_000,
    }], f.root, {
      timeoutSeconds: 10,
      timeoutMs: 10_000,
      retries: 0,
      concurrency: 2,
      onEvent: (event) => events.push(event),
      correlationId: 'hooks-test',
    });
    assert.deepEqual(result.map((item) => item.name), [
      'hook:preVerification:prepare',
      'fixture:check',
      'hook:postVerification:cleanup',
    ]);
    assert.ok(result.every((item) => item.status === 'passed'), JSON.stringify(result));
    const eventTypes = events.map((event) => event.type);
    assert.ok(eventTypes.indexOf('verification.hooks.phase.started')
      < eventTypes.indexOf('verification.check.started'));
    assert.ok(eventTypes.lastIndexOf('verification.hooks.phase.completed')
      > eventTypes.lastIndexOf('verification.check.completed'));
    assert.equal(requireMarker(f.root, 'post.marker'), 'done');
  } finally {
    f.cleanup();
  }
});


test('workspace verification policy exposes manual approval requirements and validates the type', () => {
  const required = fixture({
    scripts: {},
    forge: { verification: { requireApproval: true } },
  });
  try {
    const discovered = discoverVerificationHooks(required.root);
    assert.equal(discovered.requireApproval, true);
    assert.equal(discovered.total, 0);
  } finally {
    required.cleanup();
  }

  const invalid = fixture({ forge: { verification: { requireApproval: 'yes' } } });
  try {
    assert.throws(() => discoverVerificationHooks(invalid.root), /must be a boolean/);
  } finally {
    invalid.cleanup();
  }
});

test('a failed pre hook prevents checks but still runs cleanup hooks', async () => {
  const f = fixture({
    scripts: {
      prepare: 'node -e "process.exit(7)"',
      cleanup: 'node -e "require(\'node:fs\').writeFileSync(\'post.marker\', \'cleaned\')"',
    },
    forge: { hooks: { preVerification: ['prepare'], postVerification: ['cleanup'] } },
  });
  try {
    const result = await runVerificationLifecycleAsync([{
      adapter: 'node',
      name: 'fixture:must-not-run',
      command: process.execPath,
      args: ['-e', 'require("node:fs").writeFileSync("check.marker","ran")'],
      timeoutMs: 10_000,
    }], f.root, { timeoutSeconds: 10, timeoutMs: 10_000, retries: 0 });
    assert.equal(result[0].status, 'failed');
    assert.equal(result[1].status, 'skipped');
    assert.equal(result[2].status, 'passed');
    assert.equal(requireMarker(f.root, 'post.marker'), 'cleaned');
    assert.equal(requireMarker(f.root, 'check.marker'), null);
  } finally {
    f.cleanup();
  }
});

function requireMarker(root, name) {
  try {
    return readFileSync(path.join(root, name), 'utf8');
  } catch (cause) {
    if (cause?.code === 'ENOENT') return null;
    throw cause;
  }
}
