import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_RESOURCE_BUDGET, getProjectResourceBudget, updateProjectResourceBudget,
} from '../src/resource-budget.js';

function fixture(config = null) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-resource-budget-'));
  if (config !== null) {
    mkdirSync(path.join(root, '.forge'));
    writeFileSync(path.join(root, '.forge', 'config.json'), JSON.stringify(config));
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function configV2() {
  return {
    version: 2,
    project: 'resource-budget-fixture',
    verification: { profile: 'standard' },
    retention: { maxEvents: 5000 },
  };
}

test('resource budgets provide bounded defaults for an uninitialised workspace', () => {
  const f = fixture();
  try {
    assert.deepEqual(DEFAULT_RESOURCE_BUDGET, {
      maxConcurrency: 8,
      maxCheckTimeoutSeconds: 1800,
      maxOutputBytes: 2 * 1024 * 1024,
      maxChecksPerRun: 500,
    });
    assert.deepEqual(getProjectResourceBudget(f.root), DEFAULT_RESOURCE_BUDGET);
  } finally {
    f.cleanup();
  }
});

test('resource budget updates persist atomically and preserve unspecified values', () => {
  const f = fixture(configV2());
  try {
    const updated = updateProjectResourceBudget(f.root, {
      maxConcurrency: 3,
      maxOutputBytes: 4096,
    });
    assert.deepEqual(updated, {
      maxConcurrency: 3,
      maxCheckTimeoutSeconds: 1800,
      maxOutputBytes: 4096,
      maxChecksPerRun: 500,
    });
    assert.deepEqual(getProjectResourceBudget(f.root), updated);
    const stored = JSON.parse(readFileSync(path.join(f.root, '.forge', 'config.json'), 'utf8'));
    assert.equal(stored.verification.profile, 'standard');
    assert.deepEqual(stored.verification.resourceBudget, updated);
  } finally {
    f.cleanup();
  }
});

test('resource budget rejects unknown fields, empty updates and out-of-range limits', () => {
  const f = fixture(configV2());
  try {
    for (const changes of [
      {},
      { unsupported: 1 },
      { maxConcurrency: 0 },
      { maxConcurrency: 9 },
      { maxCheckTimeoutSeconds: 1801 },
      { maxOutputBytes: 100 },
      { maxOutputBytes: 16 * 1024 * 1024 + 1 },
      { maxChecksPerRun: 501 },
      { maxConcurrency: true },
    ]) {
      assert.throws(() => updateProjectResourceBudget(f.root, changes));
    }
    assert.deepEqual(getProjectResourceBudget(f.root), DEFAULT_RESOURCE_BUDGET);
  } finally {
    f.cleanup();
  }
});

test('legacy configuration reads safe defaults but requires migration before editing limits', () => {
  const f = fixture({ version: 1, verification: { profile: 'standard' } });
  try {
    assert.deepEqual(getProjectResourceBudget(f.root), DEFAULT_RESOURCE_BUDGET);
    assert.throws(
      () => updateProjectResourceBudget(f.root, { maxConcurrency: 2 }),
      /migrate.*forge config migrate/i,
    );
  } finally {
    f.cleanup();
  }
});

test('resource budget refuses malformed and unsupported workspace configuration', () => {
  const f = fixture({ version: 99 });
  try {
    assert.throws(() => getProjectResourceBudget(f.root), /valid version 1 or 2/);
  } finally {
    f.cleanup();
  }
  const g = fixture();
  try {
    mkdirSync(path.join(g.root, '.forge'));
    writeFileSync(path.join(g.root, '.forge', 'config.json'), '{broken');
    assert.throws(() => getProjectResourceBudget(g.root), /JSON|position/i);
  } finally {
    g.cleanup();
  }
});
