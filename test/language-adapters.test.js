import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createLanguageVerificationChecks,
  listVerificationBackends,
} from '../src/adapters/index.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-language-backends-'));
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('backend registry exposes stable language identities and native manifests', () => {
  const catalog = listVerificationBackends();
  assert.deepEqual(catalog.map((item) => item.id), ['python', 'go', 'rust', 'java', 'node']);
  assert.ok(catalog.find((item) => item.id === 'python').manifests.includes('pyproject.toml'));
  assert.ok(catalog.find((item) => item.id === 'python').checks.includes('unittest'));
  assert.ok(catalog.find((item) => item.id === 'go').manifests.includes('go.mod'));
  assert.ok(catalog.find((item) => item.id === 'rust').manifests.includes('Cargo.toml'));
  assert.ok(catalog.find((item) => item.id === 'java').manifests.includes('pom.xml'));
  assert.ok(catalog.find((item) => item.id === 'node').manifests.includes('package.json'));
  assert.ok(catalog.find((item) => item.id === 'node').checks.includes('test'));
  assert.ok(catalog.find((item) => item.id === 'node').checks.includes('eslint'));
  assert.ok(catalog.find((item) => item.id === 'node').checks.includes('prettier'));
  assert.ok(catalog.find((item) => item.id === 'node').checks.includes('biome'));
  assert.ok(catalog.find((item) => item.id === 'node').checks.includes('vitest'));
  assert.ok(catalog.find((item) => item.id === 'node').checks.includes('jest'));
  assert.ok(catalog.find((item) => item.id === 'node').checks.includes('playwright'));
  assert.ok(catalog.find((item) => item.id === 'node').checks.includes('cypress'));
  assert.ok(catalog.find((item) => item.id === 'node').manifests.includes('biome.jsonc'));
});

test('Python backend detects source tests and release-configured static analysis', (t) => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pyproject.toml'), [
      '[project]',
      'name = "forge-python-fixture"',
      '[tool.ruff]',
      'line-length = 100',
      '[tool.mypy]',
      'strict = true',
      '',
    ].join('\n'));
    mkdirSync(path.join(f.root, 'tests'));
    writeFileSync(path.join(f.root, 'tests', 'test_unit.py'), 'def test_ok(): assert True\n');
    const steps = createLanguageVerificationChecks(f.root, {
      profile: 'release',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(steps.map((step) => step.name), [
      'python:syntax', 'python:tests', 'python:ruff', 'python:mypy',
    ]);
    assert.ok(steps.every((step) => step.command === process.execPath));
    assert.ok(steps.every((step) => step.timeoutMs === 120_000));
  } finally {
    f.cleanup();
  }
});

test('Python Ruff configuration enables standard-profile lint checks', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pyproject.toml'), [
      '[project]',
      'name = "forge-ruff-project"',
      '',
      '[tool.ruff]',
      'line-length = 100',
      '',
    ].join('\n'));
    const standard = createLanguageVerificationChecks(f.root, {
      profile: 'standard',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(standard.map((step) => step.name), ['python:syntax', 'python:ruff']);
    assert.deepEqual(standard[1].args, ['-m', 'ruff', 'check', '.']);
    assert.equal(standard[1].command, process.execPath);

    const quick = createLanguageVerificationChecks(f.root, {
      profile: 'quick',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(quick.map((step) => step.name), ['python:syntax']);
  } finally {
    f.cleanup();
  }
});

test('Python Ruff adapter recognises standalone and nested Ruff configuration', () => {
  const standalone = fixture(), nested = fixture();
  try {
    writeFileSync(path.join(standalone.root, 'ruff.toml'), 'line-length = 100\n');
    const standaloneChecks = createLanguageVerificationChecks(standalone.root, {
      profile: 'standard',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(standaloneChecks.map((step) => step.name), ['python:syntax', 'python:ruff']);

    writeFileSync(path.join(nested.root, 'pyproject.toml'), [
      '[project]',
      'name = "forge-ruff-nested"',
      '',
      '[tool.ruff.lint]',
      'select = ["E", "F"]',
      '',
    ].join('\n'));
    const nestedChecks = createLanguageVerificationChecks(nested.root, {
      profile: 'standard',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(nestedChecks.map((step) => step.name), ['python:syntax', 'python:ruff']);
  } finally {
    standalone.cleanup();
    nested.cleanup();
  }
});

test('Python Ruff config symlinks are not treated as trusted project configuration', () => {
  const f = fixture();
  try {
    const target = path.join(f.root, 'outside.toml');
    const config = path.join(f.root, 'ruff.toml');
    writeFileSync(target, 'line-length = 100\n');
    symlinkSync(target, config);
    const checks = createLanguageVerificationChecks(f.root, {
      profile: 'standard',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(checks, []);
  } finally {
    f.cleanup();
  }
});

test('Python Mypy configuration enables standard-profile type checking', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pyproject.toml'), [
      '[project]',
      'name = "forge-mypy-project"',
      '',
      '[tool.mypy]',
      'strict = true',
      '',
    ].join('\n'));
    const standard = createLanguageVerificationChecks(f.root, {
      profile: 'standard',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(standard.map((step) => step.name), ['python:syntax', 'python:mypy']);
    assert.deepEqual(standard[1].args, ['-m', 'mypy', '.']);
    assert.equal(standard[1].command, process.execPath);

    const quick = createLanguageVerificationChecks(f.root, {
      profile: 'quick',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(quick.map((step) => step.name), ['python:syntax']);
  } finally {
    f.cleanup();
  }
});

test('Python Mypy adapter supports mypy.ini, .mypy.ini and setup.cfg configurations', () => {
  const fixtures = [fixture(), fixture(), fixture()];
  try {
    const configurations = [
      ['mypy.ini', '[mypy]\nstrict = True\n'],
      ['.mypy.ini', '[mypy]\nwarn_unused_configs = True\n'],
      ['setup.cfg', '[mypy]\nignore_missing_imports = True\n'],
    ];
    configurations.forEach(([filename, content], index) => {
      writeFileSync(path.join(fixtures[index].root, filename), content);
      const checks = createLanguageVerificationChecks(fixtures[index].root, {
        profile: 'standard',
        pythonCommand: process.execPath,
      });
      assert.deepEqual(checks.map((step) => step.name), ['python:syntax', 'python:mypy']);
      assert.deepEqual(checks[1].args, ['-m', 'mypy', '.']);
    });
  } finally {
    for (const f of fixtures) f.cleanup();
  }
});

test('Python Mypy configuration symlinks are ignored', () => {
  const f = fixture();
  try {
    const target = path.join(f.root, 'outside.ini');
    const config = path.join(f.root, 'mypy.ini');
    writeFileSync(target, '[mypy]\nstrict = True\n');
    symlinkSync(target, config);
    assert.deepEqual(createLanguageVerificationChecks(f.root, {
      profile: 'standard',
      pythonCommand: process.execPath,
    }), []);
  } finally {
    f.cleanup();
  }
});

test('Python Pyright configuration enables standard-profile project type checking', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pyproject.toml'), [
      '[project]',
      'name = "forge-pyright-project"',
      '',
      '[tool.pyright]',
      'typeCheckingMode = "strict"',
      '',
    ].join('\n'));
    const standard = createLanguageVerificationChecks(f.root, {
      profile: 'standard',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(standard.map((step) => step.name), ['python:syntax', 'python:pyright']);
    assert.equal(standard[1].command, 'pyright');
    assert.deepEqual(standard[1].args, ['--project', f.root]);
    assert.equal(standard[1].shell, false);
    const quick = createLanguageVerificationChecks(f.root, {
      profile: 'quick', pythonCommand: process.execPath,
    });
    assert.deepEqual(quick.map((step) => step.name), ['python:syntax']);
  } finally { f.cleanup(); }
});

test('Python Pyright adapter supports pyrightconfig.json and Windows command shims', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pyrightconfig.json'), JSON.stringify({
      typeCheckingMode: 'strict', include: ['src'],
    }));
    const standard = createLanguageVerificationChecks(f.root, {
      profile: 'standard', pythonCommand: process.execPath,
    });
    assert.deepEqual(standard.map((step) => step.name), ['python:syntax', 'python:pyright']);
    assert.equal(standard[1].command, 'pyright');
    assert.deepEqual(standard[1].args, ['--project', f.root]);
    const windows = createLanguageVerificationChecks(f.root, {
      profile: 'standard', platform: 'win32', pythonCommand: process.execPath,
    });
    assert.deepEqual(windows.map((step) => step.name), ['python:syntax', 'python:pyright']);
    assert.equal(windows[1].command, 'pyright.cmd');
    assert.equal(windows[1].shell, true);
  } finally { f.cleanup(); }
});

test('Python Pyright configuration ignores symlinked config files', () => {
  const f = fixture();
  try {
    const target = path.join(f.root, 'outside.json');
    writeFileSync(target, JSON.stringify({ typeCheckingMode: 'strict' }));
    symlinkSync(target, path.join(f.root, 'pyrightconfig.json'));
    assert.deepEqual(createLanguageVerificationChecks(f.root, {
      profile: 'standard', pythonCommand: process.execPath,
    }), []);
  } finally { f.cleanup(); }
});

test('Python Pylint configuration enables standard-profile lint checks', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pyproject.toml'), [
      '[project]',
      'name = "forge-pylint-project"',
      '',
      '[tool.pylint.main]',
      'jobs = 1',
      '',
    ].join('\n'));
    const standard = createLanguageVerificationChecks(f.root, {
      profile: 'standard',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(standard.map((step) => step.name), ['python:syntax', 'python:pylint']);
    assert.equal(standard[1].command, process.execPath);
    assert.deepEqual(standard[1].args, ['-m', 'pylint', '.']);
    const quick = createLanguageVerificationChecks(f.root, {
      profile: 'quick',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(quick.map((step) => step.name), ['python:syntax']);
  } finally { f.cleanup(); }
});

test('Python Pylint adapter recognises standalone and setup.cfg configurations', () => {
  const standalone = fixture(), setup = fixture();
  try {
    writeFileSync(path.join(standalone.root, '.pylintrc'), '[MAIN]\njobs=1\n');
    const standaloneChecks = createLanguageVerificationChecks(standalone.root, {
      profile: 'standard', pythonCommand: process.execPath,
    });
    assert.deepEqual(standaloneChecks.map((step) => step.name), ['python:syntax', 'python:pylint']);

    writeFileSync(path.join(setup.root, 'setup.cfg'), [
      '[metadata]',
      'name = forge-pylint-setup',
      '',
      '[pylint.messages_control]',
      'disable = missing-docstring',
      '',
    ].join('\n'));
    const setupChecks = createLanguageVerificationChecks(setup.root, {
      profile: 'standard', pythonCommand: process.execPath,
    });
    assert.deepEqual(setupChecks.map((step) => step.name), ['python:syntax', 'python:pylint']);
  } finally {
    standalone.cleanup();
    setup.cleanup();
  }
});

test('Python Pylint configuration ignores symlinked config files', () => {
  const f = fixture();
  try {
    const target = path.join(f.root, 'outside.pylintrc');
    writeFileSync(target, '[MAIN]\njobs=1\n');
    symlinkSync(target, path.join(f.root, '.pylintrc'));
    assert.deepEqual(createLanguageVerificationChecks(f.root, {
      profile: 'standard', pythonCommand: process.execPath,
    }), []);
  } finally { f.cleanup(); }
});

test('Python backend detects unittest.TestCase suites separately from pytest tests', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pyproject.toml'), '[project]\nname="forge-python-unittest"\n');
    mkdirSync(path.join(f.root, 'tests'));
    writeFileSync(path.join(f.root, 'tests', 'test_case.py'), [
      'import unittest',
      '',
      'class ExampleTests(unittest.TestCase):',
      '    def test_valid(self):',
      '        self.assertTrue(True)',
      '',
    ].join('\n'));
    const standard = createLanguageVerificationChecks(f.root, {
      profile: 'standard',
      pythonCommand: process.execPath,
    });
    assert.deepEqual(standard.map((step) => step.name), [
      'python:syntax', 'python:tests', 'python:unittest',
    ]);
    assert.deepEqual(standard[2].args, ['-m', 'unittest', 'discover', '-v']);
  } finally {
    f.cleanup();
  }
});

test('Node backend discovers built-in tests without duplicating a declared package test script', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-node-fixture',
      version: '1.0.0',
      type: 'module',
    }));
    mkdirSync(path.join(f.root, 'test'), { recursive: true });
    mkdirSync(path.join(f.root, 'node_modules', 'ignored'), { recursive: true });
    writeFileSync(path.join(f.root, 'test', 'math.test.mjs'), [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('adds numbers', () => assert.equal(2 + 2, 4));",
      '',
    ].join('\n'));
    writeFileSync(path.join(f.root, 'node_modules', 'ignored', 'vendor.test.js'), 'throw new Error("must not run");\n');
    const checks = createLanguageVerificationChecks(f.root, { profile: 'quick' });
    assert.deepEqual(checks.map((step) => step.name), ['node:test']);
    assert.equal(checks[0].command, process.execPath);
    assert.deepEqual(checks[0].args, ['--test', path.join('test', 'math.test.mjs')]);

    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-node-script-fixture',
      version: '1.0.0',
      scripts: { test: 'node --test' },
    }));
    assert.deepEqual(createLanguageVerificationChecks(f.root, { profile: 'quick' }), []);
  } finally {
    f.cleanup();
  }
});

test('Node backend discovers flat ESLint config and runs the project-local linter', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'eslint.config.mjs'), 'export default [];\\n');
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'eslint');
    writeFileSync(executable, '#!/bin/sh\\nexit 0\\n');
    const checks = createLanguageVerificationChecks(f.root, { profile: 'standard' });
    assert.deepEqual(checks.map((step) => step.name), ['node:eslint']);
    assert.equal(checks[0].command, executable);
    assert.deepEqual(checks[0].args, ['--max-warnings', '0', '.']);
    assert.equal(checks[0].shell, false);
    assert.equal(checks[0].timeoutMs, 180_000);
  } finally {
    f.cleanup();
  }
});

test('Node backend recognises legacy and package.json ESLint configuration', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, '.eslintrc.json'), JSON.stringify({ root: true }));
    const legacy = createLanguageVerificationChecks(f.root);
    assert.deepEqual(legacy.map((step) => step.name), ['node:eslint']);
    assert.equal(legacy[0].command, 'eslint');

    rmSync(path.join(f.root, '.eslintrc.json'));
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-eslint-inline-config',
      version: '1.0.0',
      eslintConfig: { root: true, env: { node: true } },
    }));
    const inline = createLanguageVerificationChecks(f.root);
    assert.deepEqual(inline.map((step) => step.name), ['node:eslint']);
  } finally {
    f.cleanup();
  }
});

test('Node backend uses the Windows ESLint command shim', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'eslint.config.js'), 'export default [];\\n');
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'eslint.cmd');
    writeFileSync(executable, '@echo off\\r\\nexit /b 0\\r\\n');
    const checks = createLanguageVerificationChecks(f.root, { platform: 'win32' });
    assert.deepEqual(checks.map((step) => step.name), ['node:eslint']);
    assert.equal(checks[0].command, executable);
    assert.equal(checks[0].shell, true);
  } finally {
    f.cleanup();
  }
});

test('Node backend discovers Prettier configuration and runs the local formatter check', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'prettier.config.mjs'), 'export default {};\\n');
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'prettier');
    writeFileSync(executable, '#!/bin/sh\\nexit 0\\n');
    const checks = createLanguageVerificationChecks(f.root, { profile: 'standard' });
    assert.deepEqual(checks.map((step) => step.name), ['node:prettier']);
    assert.equal(checks[0].command, executable);
    assert.deepEqual(checks[0].args, ['--check', '.']);
    assert.equal(checks[0].shell, false);
    assert.equal(checks[0].timeoutMs, 180_000);
  } finally {
    f.cleanup();
  }
});

test('Node backend discovers package.json and legacy Prettier configuration', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, '.prettierrc.yaml'), 'singleQuote: true\\n');
    assert.deepEqual(createLanguageVerificationChecks(f.root).map((step) => step.name), ['node:prettier']);

    rmSync(path.join(f.root, '.prettierrc.yaml'));
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-prettier-inline-config',
      version: '1.0.0',
      prettier: { singleQuote: true },
    }));
    const inline = createLanguageVerificationChecks(f.root);
    assert.deepEqual(inline.map((step) => step.name), ['node:prettier']);
    assert.equal(inline[0].command, 'prettier');
  } finally {
    f.cleanup();
  }
});

test('Node backend uses the Windows Prettier command shim', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, '.prettierrc'), '{}\\n');
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'prettier.cmd');
    writeFileSync(executable, '@echo off\\r\\nexit /b 0\\r\\n');
    const checks = createLanguageVerificationChecks(f.root, { platform: 'win32' });
    assert.deepEqual(checks.map((step) => step.name), ['node:prettier']);
    assert.equal(checks[0].command, executable);
    assert.equal(checks[0].shell, true);
  } finally {
    f.cleanup();
  }
});

test('Node backend discovers Biome config and runs the local combined check', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'biome.json'), JSON.stringify({
      '$schema': 'https://biomejs.dev/schemas/2.0.0/schema.json',
      formatter: { enabled: true },
      linter: { enabled: true },
    }));
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'biome');
    writeFileSync(executable, '#!/bin/sh\\nexit 0\\n');
    const checks = createLanguageVerificationChecks(f.root, { profile: 'standard' });
    assert.deepEqual(checks.map((step) => step.name), ['node:biome']);
    assert.equal(checks[0].command, executable);
    assert.deepEqual(checks[0].args, ['check', '.']);
    assert.equal(checks[0].shell, false);
    assert.equal(checks[0].timeoutMs, 180_000);
  } finally {
    f.cleanup();
  }
});

test('Node backend accepts Biome JSONC configuration and falls back to platform lookup', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'biome.jsonc'), '{ // local configuration\\n "formatter": { "enabled": true }\\n}\\n');
    const checks = createLanguageVerificationChecks(f.root);
    assert.deepEqual(checks.map((step) => step.name), ['node:biome']);
    assert.equal(checks[0].command, 'biome');
    assert.equal(checks[0].shell, false);
  } finally {
    f.cleanup();
  }
});

test('Node backend uses the Windows Biome command shim', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'biome.json'), '{}\\n');
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'biome.cmd');
    writeFileSync(executable, '@echo off\\r\\nexit /b 0\\r\\n');
    const checks = createLanguageVerificationChecks(f.root, { platform: 'win32' });
    assert.deepEqual(checks.map((step) => step.name), ['node:biome']);
    assert.equal(checks[0].command, executable);
    assert.equal(checks[0].shell, true);
  } finally {
    f.cleanup();
  }
});

test('Vitest config invokes vitest run and suppresses duplicate Node built-in test discovery', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'vitest.config.ts'), 'import { defineConfig } from "vitest/config";\\nexport default defineConfig({ test: { environment: "node" } });\\n');
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-vitest-fixture',
      version: '1.0.0',
      devDependencies: { vitest: '^3.0.0' },
    }));
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'vitest');
    writeFileSync(executable, '#!/bin/sh\\nexit 0\\n');
    mkdirSync(path.join(f.root, 'test'));
    writeFileSync(path.join(f.root, 'test', 'legacy.test.js'), 'import test from "node:test";\\n');
    const checks = createLanguageVerificationChecks(f.root);
    assert.deepEqual(checks.map((step) => step.name), ['node:vitest']);
    assert.equal(checks[0].command, executable);
    assert.deepEqual(checks[0].args, ['run']);
    assert.equal(checks[0].shell, false);
    assert.equal(checks[0].timeoutMs, 240_000);
  } finally {
    f.cleanup();
  }
});

test('Vitest detection supports workspace config and dependency-only setups without local CLI installs', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'vitest.workspace.mjs'), 'export default [];\\n');
    const workspace = createLanguageVerificationChecks(f.root);
    assert.deepEqual(workspace.map((step) => step.name), ['node:vitest']);
    assert.equal(workspace[0].command, 'vitest');

    rmSync(path.join(f.root, 'vitest.workspace.mjs'));
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-vitest-dependency-only',
      version: '1.0.0',
      dependencies: { vitest: '^3.0.0' },
    }));
    const dependencyOnly = createLanguageVerificationChecks(f.root);
    assert.deepEqual(dependencyOnly.map((step) => step.name), ['node:vitest']);
  } finally {
    f.cleanup();
  }
});

test('Vitest backend uses the Windows command shim and respects a declared test script', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'vitest.config.js'), 'export default {};\\n');
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'vitest.cmd');
    writeFileSync(executable, '@echo off\\r\\nexit /b 0\\r\\n');
    const checks = createLanguageVerificationChecks(f.root, { platform: 'win32' });
    assert.deepEqual(checks.map((step) => step.name), ['node:vitest']);
    assert.equal(checks[0].command, executable);
    assert.equal(checks[0].shell, true);

    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-vitest-user-script',
      version: '1.0.0',
      scripts: { test: 'vitest run --passWithNoTests' },
      devDependencies: { vitest: '^3.0.0' },
    }));
    assert.deepEqual(createLanguageVerificationChecks(f.root, { platform: 'win32' }), []);
  } finally {
    f.cleanup();
  }
});

test('Jest config invokes Jest in-band and prevents duplicate Node/Vitest test runs', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'jest.config.cjs'), 'module.exports = { testEnvironment: "node" };\\n');
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-jest-fixture',
      version: '1.0.0',
      devDependencies: { jest: '^30.0.0' },
    }));
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'jest');
    writeFileSync(executable, '#!/bin/sh\\nexit 0\\n');
    mkdirSync(path.join(f.root, 'test'));
    writeFileSync(path.join(f.root, 'test', 'legacy.test.js'), 'throw new Error("must not run with Jest");\\n');
    const checks = createLanguageVerificationChecks(f.root);
    assert.deepEqual(checks.map((step) => step.name), ['node:jest']);
    assert.equal(checks[0].command, executable);
    assert.deepEqual(checks[0].args, ['--runInBand']);
    assert.equal(checks[0].shell, false);
    assert.equal(checks[0].timeoutMs, 240_000);
  } finally {
    f.cleanup();
  }
});

test('Jest detection supports package.json configuration and dependency-only setups', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-jest-inline-config',
      version: '1.0.0',
      jest: { testEnvironment: 'node' },
    }));
    const inline = createLanguageVerificationChecks(f.root);
    assert.deepEqual(inline.map((step) => step.name), ['node:jest']);

    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-jest-dependency-only',
      version: '1.0.0',
      dependencies: { jest: '^30.0.0' },
    }));
    assert.deepEqual(createLanguageVerificationChecks(f.root).map((step) => step.name), ['node:jest']);
  } finally {
    f.cleanup();
  }
});

test('Jest config uses the Windows command shim and explicit package test scripts remain authoritative', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'jest.config.js'), 'module.exports = {};\\n');
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'jest.cmd');
    writeFileSync(executable, '@echo off\\r\\nexit /b 0\\r\\n');
    const checks = createLanguageVerificationChecks(f.root, { platform: 'win32' });
    assert.deepEqual(checks.map((step) => step.name), ['node:jest']);
    assert.equal(checks[0].command, executable);
    assert.equal(checks[0].shell, true);

    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-jest-user-script',
      version: '1.0.0',
      scripts: { test: 'jest --runInBand' },
      devDependencies: { jest: '^30.0.0' },
    }));
    assert.deepEqual(createLanguageVerificationChecks(f.root, { platform: 'win32' }), []);
  } finally {
    f.cleanup();
  }
});

test('Vitest and Jest adapters can coexist when both are explicitly configured', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'vitest.config.ts'), 'export default {};\\n');
    writeFileSync(path.join(f.root, 'jest.config.cjs'), 'module.exports = {};\\n');
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-multi-runner-fixture',
      version: '1.0.0',
      devDependencies: { vitest: '^3.0.0', jest: '^30.0.0' },
    }));
    assert.deepEqual(createLanguageVerificationChecks(f.root).map((step) => step.name), ['node:vitest', 'node:jest']);
  } finally {
    f.cleanup();
  }
});

test('Playwright config invokes the test runner and suppresses duplicate Node tests', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'playwright.config.ts'), 'import { defineConfig } from "@playwright/test";\\nexport default defineConfig({ testDir: "./e2e" });\\n');
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-playwright-fixture',
      version: '1.0.0',
      devDependencies: { '@playwright/test': '^1.52.0' },
    }));
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'playwright');
    writeFileSync(executable, '#!/bin/sh\\nexit 0\\n');
    mkdirSync(path.join(f.root, 'test'));
    writeFileSync(path.join(f.root, 'test', 'old.test.js'), 'throw new Error("must not run twice");\\n');
    const checks = createLanguageVerificationChecks(f.root);
    assert.deepEqual(checks.map((step) => step.name), ['node:playwright']);
    assert.equal(checks[0].command, executable);
    assert.deepEqual(checks[0].args, ['test']);
    assert.equal(checks[0].shell, false);
    assert.equal(checks[0].timeoutMs, 300_000);
  } finally {
    f.cleanup();
  }
});

test('Playwright detection supports config-only and dependency-only projects', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'playwright.config.mjs'), 'export default {};\\n');
    assert.deepEqual(createLanguageVerificationChecks(f.root).map((step) => step.name), ['node:playwright']);

    rmSync(path.join(f.root, 'playwright.config.mjs'));
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-playwright-dependency-only',
      version: '1.0.0',
      dependencies: { '@playwright/test': '^1.52.0' },
    }));
    assert.deepEqual(createLanguageVerificationChecks(f.root).map((step) => step.name), ['node:playwright']);
    assert.equal(createLanguageVerificationChecks(f.root)[0].command, 'playwright');
  } finally {
    f.cleanup();
  }
});

test('Playwright adapter uses the Windows command shim and respects declared test scripts', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'playwright.config.js'), 'module.exports = {};\\n');
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'playwright.cmd');
    writeFileSync(executable, '@echo off\\r\\nexit /b 0\\r\\n');
    const checks = createLanguageVerificationChecks(f.root, { platform: 'win32' });
    assert.deepEqual(checks.map((step) => step.name), ['node:playwright']);
    assert.equal(checks[0].command, executable);
    assert.equal(checks[0].shell, true);

    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-playwright-user-script',
      version: '1.0.0',
      scripts: { test: 'playwright test' },
      devDependencies: { '@playwright/test': '^1.52.0' },
    }));
    assert.deepEqual(createLanguageVerificationChecks(f.root, { platform: 'win32' }), []);
  } finally {
    f.cleanup();
  }
});

test('Cypress config invokes cypress run and suppresses duplicate Node tests', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'cypress.config.ts'), 'export default { e2e: { specPattern: "cypress/e2e/**/*.cy.ts" } };\\n');
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-cypress-fixture',
      version: '1.0.0',
      devDependencies: { cypress: '^14.0.0' },
    }));
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'cypress');
    writeFileSync(executable, '#!/bin/sh\\nexit 0\\n');
    mkdirSync(path.join(f.root, 'test'));
    writeFileSync(path.join(f.root, 'test', 'legacy.test.js'), 'throw new Error("must not run twice");\\n');
    const checks = createLanguageVerificationChecks(f.root);
    assert.deepEqual(checks.map((step) => step.name), ['node:cypress']);
    assert.equal(checks[0].command, executable);
    assert.deepEqual(checks[0].args, ['run']);
    assert.equal(checks[0].shell, false);
    assert.equal(checks[0].timeoutMs, 300_000);
  } finally {
    f.cleanup();
  }
});

test('Cypress detection supports config-only and dependency-only projects', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'cypress.config.mjs'), 'export default {};\\n');
    assert.deepEqual(createLanguageVerificationChecks(f.root).map((step) => step.name), ['node:cypress']);

    rmSync(path.join(f.root, 'cypress.config.mjs'));
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-cypress-dependency-only',
      version: '1.0.0',
      dependencies: { cypress: '^14.0.0' },
    }));
    assert.deepEqual(createLanguageVerificationChecks(f.root).map((step) => step.name), ['node:cypress']);
    assert.equal(createLanguageVerificationChecks(f.root)[0].command, 'cypress');
  } finally {
    f.cleanup();
  }
});

test('Cypress adapter uses the Windows command shim and respects declared test scripts', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'cypress.config.js'), 'module.exports = {};\\n');
    mkdirSync(path.join(f.root, 'node_modules', '.bin'), { recursive: true });
    const executable = path.join(f.root, 'node_modules', '.bin', 'cypress.cmd');
    writeFileSync(executable, '@echo off\\r\\nexit /b 0\\r\\n');
    const checks = createLanguageVerificationChecks(f.root, { platform: 'win32' });
    assert.deepEqual(checks.map((step) => step.name), ['node:cypress']);
    assert.equal(checks[0].command, executable);
    assert.equal(checks[0].shell, true);

    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      name: 'forge-cypress-user-script',
      version: '1.0.0',
      scripts: { test: 'cypress run' },
      devDependencies: { cypress: '^14.0.0' },
    }));
    assert.deepEqual(createLanguageVerificationChecks(f.root, { platform: 'win32' }), []);
  } finally {
    f.cleanup();
  }
});

test('Go backend adds vetting and race instrumentation to the release profile', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'go.mod'), 'module example.com/fixture\n\ngo 1.22\n');
    const quick = createLanguageVerificationChecks(f.root, { profile: 'quick' });
    const release = createLanguageVerificationChecks(f.root, { profile: 'release' });
    assert.deepEqual(quick.map((step) => step.name), ['go:tests']);
    assert.deepEqual(release.map((step) => step.name), ['go:tests', 'go:vet']);
    assert.deepEqual(release[0].args, ['test', '-race', './...']);
  } finally {
    f.cleanup();
  }
});

test('Rust backend schedules tests, format validation and release Clippy', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'Cargo.toml'), '[package]\nname="fixture"\nversion="0.1.0"\n');
    const quick = createLanguageVerificationChecks(f.root, { profile: 'quick' });
    const standard = createLanguageVerificationChecks(f.root, { profile: 'standard' });
    const release = createLanguageVerificationChecks(f.root, { profile: 'release' });
    assert.deepEqual(quick.map((step) => step.name), ['rust:tests']);
    assert.deepEqual(standard.map((step) => step.name), ['rust:tests', 'rust:format']);
    assert.deepEqual(release.map((step) => step.name), ['rust:tests', 'rust:format', 'rust:clippy']);
    assert.deepEqual(release[2].args, ['clippy', '--all-targets', '--', '-D', 'warnings']);
  } finally {
    f.cleanup();
  }
});

test('Java backend prefers Maven and Gradle project wrappers', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pom.xml'), '<project/>');
    writeFileSync(path.join(f.root, 'settings.gradle.kts'), 'rootProject.name = "fixture"\n');
    writeFileSync(path.join(f.root, 'mvnw'), '#!/bin/sh\nexit 0\n');
    writeFileSync(path.join(f.root, 'gradlew'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(f.root, 'mvnw'), 0o755);
    chmodSync(path.join(f.root, 'gradlew'), 0o755);
    const steps = createLanguageVerificationChecks(f.root, { profile: 'standard', platform: 'linux' });
    assert.deepEqual(steps.map((step) => step.name), ['java:maven', 'java:gradle']);
    assert.equal(steps[0].command, path.join(f.root, 'mvnw'));
    assert.equal(steps[1].command, path.join(f.root, 'gradlew'));
    assert.deepEqual(steps[0].args, ['-B', 'verify']);
    assert.deepEqual(steps[1].args, ['check']);
  } finally {
    f.cleanup();
  }
});

test('Java backend selects native Windows wrapper names without invoking a shell on Unix', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pom.xml'), '<project/>');
    writeFileSync(path.join(f.root, 'mvnw.cmd'), '@echo off\r\nexit /b 0\r\n');
    const steps = createLanguageVerificationChecks(f.root, { platform: 'win32' });
    assert.equal(steps[0].command, path.join(f.root, 'mvnw.cmd'));
    assert.equal(steps[0].shell, true);
  } finally {
    f.cleanup();
  }
});

test('backend discovery ignores directories without supported project manifests', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'notes.txt'), 'No build manifest.\n');
    assert.deepEqual(createLanguageVerificationChecks(f.root), []);
  } finally {
    f.cleanup();
  }
});
