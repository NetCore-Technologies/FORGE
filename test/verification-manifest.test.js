import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVerificationPlan, runVerificationPlanAsync } from '../src/verify.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-manifest-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function writeManifest(root, forge, scripts = {}) {
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'manifest-fixture',
    version: '1.0.0',
    scripts,
    forge,
  }));
}

test('manifest checks are discovered, allowlisted per profile and dependency ordered', () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.root, 'docs'));
    writeFileSync(path.join(f.root, 'docs', 'README.md'), 'docs');
    writeManifest(f.root, {
      verification: {
        commandAllowlist: {
          quick: ['docs:verify', 'release:package'],
        },
        checks: [
          {
            id: 'package',
            script: 'release:package',
            profiles: ['quick'],
            dependsOn: ['manifest:docs'],
          },
          {
            id: 'docs',
            script: 'docs:verify',
            profiles: ['quick'],
            dependsOn: ['node:lint'],
            when: { allExists: ['docs', 'docs/README.md'] },
          },
        ],
      },
    }, {
      lint: 'node -e "process.exit(0)"',
      test: 'node -e "process.exit(0)"',
      'docs:verify': 'node -e "process.exit(0)"',
      'release:package': 'node -e "process.exit(0)"',
    });

    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    const names = plan.steps.map((step) => step.name);
    assert.ok(names.includes('manifest:docs'));
    assert.ok(names.includes('manifest:package'));
    assert.ok(names.indexOf('node:lint') < names.indexOf('manifest:docs'));
    assert.ok(names.indexOf('manifest:docs') < names.indexOf('manifest:package'));
    assert.equal(plan.steps.find((step) => step.name === 'manifest:docs').enabled, true);
    assert.deepEqual(plan.steps.find((step) => step.name === 'manifest:package').dependsOn, ['manifest:docs']);
  } finally {
    f.cleanup();
  }
});

test('manifest checks cannot run unless the selected profile explicitly allows their scripts', () => {
  const f = fixture();
  try {
    writeManifest(f.root, {
      verification: {
        commandAllowlist: { quick: ['lint'] },
        checks: [{ id: 'publish', script: 'publish', profiles: ['quick'] }],
      },
    }, { publish: 'node -e "process.exit(0)"' });
    assert.throws(
      () => createVerificationPlan(f.root, { profile: 'quick' }),
      /not allowed for the quick profile/,
    );
  } finally {
    f.cleanup();
  }
});

test('manifest rejects unknown dependencies, dependency cycles and unsafe condition paths', () => {
  const f = fixture();
  try {
    const make = (checks) => writeManifest(f.root, {
      verification: {
        commandAllowlist: { quick: ['a', 'b'] },
        checks,
      },
    }, {
      a: 'node -e "process.exit(0)"',
      b: 'node -e "process.exit(0)"',
    });
    make([{ id: 'a', script: 'a', dependsOn: ['manifest:missing'] }]);
    assert.throws(() => createVerificationPlan(f.root, { profile: 'quick' }), /unknown check/);

    make([
      { id: 'a', script: 'a', dependsOn: ['manifest:b'] },
      { id: 'b', script: 'b', dependsOn: ['manifest:a'] },
    ]);
    assert.throws(() => createVerificationPlan(f.root, { profile: 'quick' }), /contain a cycle/);

    make([{ id: 'a', script: 'a', when: { exists: '../outside' } }]);
    assert.throws(() => createVerificationPlan(f.root, { profile: 'quick' }), /relative paths|parent segments/);
  } finally {
    f.cleanup();
  }
});

test('conditional checks are skipped and failed prerequisites skip dependants', async () => {
  const f = fixture();
  try {
    writeManifest(f.root, {
      verification: {
        commandAllowlist: { quick: ['conditional', 'dependent'] },
        checks: [
          { id: 'conditional', script: 'conditional', profiles: ['quick'], when: { exists: 'docs/README.md' } },
          { id: 'dependent', script: 'dependent', profiles: ['quick'], dependsOn: ['manifest:conditional'] },
        ],
      },
    }, {
      conditional: 'node -e "process.exit(0)"',
      dependent: 'node -e "process.exit(0)"',
    });
    const plan = createVerificationPlan(f.root, { profile: 'quick' });
    const results = await runVerificationPlanAsync(plan.steps, f.root, { concurrency: 2 });
    const byName = new Map(results.map((result) => [result.name, result]));
    assert.equal(byName.get('manifest:conditional').status, 'skipped');
    assert.equal(byName.get('manifest:dependent').status, 'skipped');
    assert.match(byName.get('manifest:conditional').error, /condition/);
    assert.match(byName.get('manifest:dependent').error, /prerequisite/);
  } finally {
    f.cleanup();
  }
});

test('a failed prerequisite prevents its dependent process from running', async () => {
  const f = fixture();
  try {
    const marker = path.join(f.root, 'dependent-ran');
    const results = await runVerificationPlanAsync([
      {
        name: 'fixture:compile',
        command: process.execPath,
        args: ['-e', 'process.exit(1)'],
        timeoutMs: 5000,
      },
      {
        name: 'fixture:package',
        dependsOn: ['fixture:compile'],
        command: process.execPath,
        args: ['-e', 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "yes")'],
        timeoutMs: 5000,
      },
    ], f.root, { concurrency: 2 });
    assert.equal(results[0].status, 'failed');
    assert.equal(results[1].status, 'skipped');
    assert.equal(existsSync(marker), false);
  } finally {
    f.cleanup();
  }
});
