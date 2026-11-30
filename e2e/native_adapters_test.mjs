import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createVerificationPlan, runVerificationPlan } from '../src/verify.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'forge-native-adapters-'));
try {
  const node = path.join(root, 'node');
  await mkdir(path.join(node, 'test'), { recursive: true });
  await writeFile(path.join(node, 'package.json'), JSON.stringify({
    name: 'forge-node-adapter-fixture',
    version: '1.0.0',
    type: 'module',
  }));
  await writeFile(path.join(node, 'test', 'math.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('the built-in runner executes this fixture', () => assert.equal(6 * 7, 42));",
    '',
  ].join('\\n'));
  const nodePlan = createVerificationPlan(node, { profile: 'standard' });
  assert.deepEqual(nodePlan.steps.map((step) => step.name), ['node:test']);
  const nodeResults = runVerificationPlan(nodePlan.steps, node, { capture: true, timeoutMs: 30000 });
  assert.ok(nodeResults.every((result) => result.status === 'passed'),
    'Node test adapter failed: ' + JSON.stringify(nodeResults));

  const go = path.join(root, 'go');
  await mkdir(go);
  await writeFile(path.join(go, 'go.mod'), 'module example.com/forge-fixture\n\ngo 1.22\n');
  await writeFile(path.join(go, 'math.go'), 'package fixture\n\nfunc Add(a, b int) int {\n\treturn a + b\n}\n');
  await writeFile(path.join(go, 'math_test.go'), 'package fixture\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tif Add(2, 3) != 5 {\n\t\tt.Fatal("unexpected sum")\n\t}\n}\n');
  const goPlan = createVerificationPlan(go, { profile: 'release' });
  assert.deepEqual(goPlan.steps.map((step) => step.name), ['go:tests', 'go:vet']);
  assert.deepEqual(goPlan.steps[0].args, ['test', '-race', './...']);
  const goResults = runVerificationPlan(goPlan.steps, go, { capture: true, timeoutMs: 120000 });
  assert.ok(goResults.every((result) => result.status === 'passed'),
    'Go adapter failed: ' + JSON.stringify(goResults));

  const rust = path.join(root, 'rust');
  await mkdir(path.join(rust, 'src'), { recursive: true });
  await writeFile(path.join(rust, 'Cargo.toml'), '[package]\nname = "forge-fixture"\nversion = "0.1.0"\nedition = "2021"\n');
  await writeFile(path.join(rust, 'src', 'lib.rs'), [
    'pub fn add(left: u64, right: u64) -> u64 {',
    '    left + right',
    '}',
    '',
    '#[cfg(test)]',
    'mod tests {',
    '    use super::*;',
    '',
    '    #[test]',
    '    fn adds_numbers() {',
    '        assert_eq!(add(2, 2), 4);',
    '    }',
    '}',
    '',
  ].join('\n'));
  const rustPlan = createVerificationPlan(rust, { profile: 'release' });
  assert.deepEqual(rustPlan.steps.map((step) => step.name), ['rust:tests', 'rust:format', 'rust:clippy']);
  const rustResults = runVerificationPlan(rustPlan.steps, rust, { capture: true, timeoutMs: 180000 });
  assert.ok(rustResults.every((result) => result.status === 'passed'),
    'Rust adapter failed: ' + JSON.stringify(rustResults));

  process.stdout.write('Node test, Go test/vet and Rust test/fmt adapters passed.\n');
} finally {
  await rm(root, { recursive: true, force: true });
}
