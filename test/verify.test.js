import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVerificationPlan } from '../src/verify.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-plan-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('Node profiles select progressively broader declared checks', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'package.json'), JSON.stringify({
      scripts: { lint: 'eslint .', typecheck: 'tsc', test: 'node --test', build: 'node build.js', audit: 'npm audit' },
    }));
    assert.deepEqual(createVerificationPlan(f.root, { profile: 'quick' }).steps.map((step) => step.name), ['node:lint', 'node:typecheck', 'node:test']);
    assert.deepEqual(createVerificationPlan(f.root).steps.map((step) => step.name), ['node:lint', 'node:typecheck', 'node:test', 'node:build']);
    assert.ok(createVerificationPlan(f.root, { profile: 'release' }).steps.some((step) => step.name === 'node:audit'));
  } finally { f.cleanup(); }
});

test('Python projects add syntax and pytest checks when tests exist', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.root, 'pyproject.toml'), '[project]\nname = "fixture"\n');
    mkdirSync(path.join(f.root, 'tests', 'unit'), { recursive: true });
    writeFileSync(path.join(f.root, 'tests', 'unit', 'test_sample.py'), 'def test_sample():\n    assert True\n');
    const plan = createVerificationPlan(f.root);
    assert.deepEqual(plan.steps.map((step) => step.name), ['python:syntax', 'python:tests']);
    assert.deepEqual(plan.steps[1].args, ['-m', 'pytest', '-q']);
  } finally { f.cleanup(); }
});

test('Go and Rust manifests receive native toolchain checks', () => {
  const go = fixture(), rust = fixture();
  try {
    writeFileSync(path.join(go.root, 'go.mod'), 'module example.test/forge\n');
    assert.deepEqual(createVerificationPlan(go.root).steps.map((step) => step.name), ['go:tests', 'go:vet']);
    writeFileSync(path.join(rust.root, 'Cargo.toml'), '[package]\nname = "fixture"\n');
    assert.deepEqual(createVerificationPlan(rust.root).steps.map((step) => step.name), ['rust:tests', 'rust:format']);
    assert.ok(createVerificationPlan(rust.root, { profile: 'release' }).steps.some((step) => step.name === 'rust:clippy'));
  } finally { go.cleanup(); rust.cleanup(); }
});

test('invalid profiles and unsupported projects return actionable errors', () => {
  const f = fixture();
  try {
    assert.throws(() => createVerificationPlan(f.root, { profile: 'everything' }), /quick, standard, release/);
    assert.throws(() => createVerificationPlan(f.root), /no supported project checks found/);
  } finally { f.cleanup(); }
});
