import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanProjectLanguages } from '../src/language-report.js';
import { main } from '../src/cli.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-language-report-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('language report calculates percentages from recognised source bytes and keeps Python/Rust visible', () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.root, 'src'));
    writeFileSync(path.join(f.root, 'src', 'main.js'), 'x'.repeat(100));
    writeFileSync(path.join(f.root, 'src', 'main.py'), 'p'.repeat(50));
    writeFileSync(path.join(f.root, 'src', 'lib.rs'), 'r'.repeat(25));
    const result = scanProjectLanguages(f.root);
    const byId = new Map(result.languages.map((language) => [language.id, language]));
    assert.equal(result.sourceFiles, 3);
    assert.equal(result.sourceBytes, 175);
    assert.equal(byId.get('javascript').percentage, 57.14);
    assert.equal(byId.get('python').percentage, 28.57);
    assert.equal(byId.get('rust').percentage, 14.29);
    assert.equal(byId.get('python').verificationAdapter.available, true);
    assert.ok(byId.get('python').verificationAdapter.checks.includes('syntax'));
    assert.ok(byId.get('python').verificationAdapter.checks.includes('mypy'));
    assert.ok(byId.get('python').verificationAdapter.checks.includes('pyright'));
    assert.ok(byId.get('python').verificationAdapter.checks.includes('pylint'));
    assert.ok(byId.get('python').verificationAdapter.checks.includes('ruff'));
    assert.ok(byId.get('rust').verificationAdapter.checks.includes('clippy'));
    assert.equal(result.adapters.find((adapter) => adapter.id === 'node').detected, true);
    assert.equal(result.adapters.find((adapter) => adapter.id === 'python').detected, true);
    assert.equal(result.adapters.find((adapter) => adapter.id === 'rust').detected, true);
  } finally { f.cleanup(); }
});

test('language report excludes dependencies, generated output and symbolic links', () => {
  const f = fixture();
  const external = path.join(os.tmpdir(), 'forge-outside-rust-' + process.pid + '.rs');
  try {
    mkdirSync(path.join(f.root, 'node_modules', 'nested'), { recursive: true });
    mkdirSync(path.join(f.root, 'target'), { recursive: true });
    writeFileSync(path.join(f.root, 'node_modules', 'nested', 'dependency.py'), 'x'.repeat(200));
    writeFileSync(path.join(f.root, 'target', 'generated.rs'), 'x'.repeat(200));
    writeFileSync(external, 'x'.repeat(100));
    symlinkSync(external, path.join(f.root, 'linked.rs'));
    const result = scanProjectLanguages(f.root);
    const byId = new Map(result.languages.map((language) => [language.id, language]));
    assert.equal(result.sourceFiles, 0);
    assert.equal(byId.get('python').percentage, 0);
    assert.equal(byId.get('rust').percentage, 0);
    assert.equal(byId.get('python').verificationAdapter.available, true);
    assert.equal(byId.get('rust').verificationAdapter.available, true);
  } finally {
    f.cleanup();
    rmSync(external, { force: true });
  }
});

test('language report is bounded and flags truncated scans', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'a.js'), '123');
    writeFileSync(path.join(f.root, 'b.py'), '456');
    const result = scanProjectLanguages(f.root, { maxEntries: 1 });
    assert.equal(result.truncated, true);
    assert.ok(result.inspectedEntries >= 2);
  } finally { f.cleanup(); }
});

test('forge languages command returns the same percentage report as JSON', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'app.py'), 'print("hello")\n');
    writeFileSync(path.join(f.root, 'main.rs'), 'fn main() {}\n');
    const stdout = { value: '' };
    const code = await main(['languages', '--json'], {
      cwd: f.root,
      stdout: { write: (chunk) => { stdout.value += String(chunk); } },
      stderr: { write: () => {} },
    });
    assert.equal(code, 0);
    const report = JSON.parse(stdout.value);
    assert.equal(report.sourceFiles, 2);
    assert.ok(report.languages.some((language) => language.id === 'python' && language.percentage > 0));
    assert.ok(report.languages.some((language) => language.id === 'rust' && language.percentage > 0));
  } finally { f.cleanup(); }
});
