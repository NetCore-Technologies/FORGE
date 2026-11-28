import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectRoadmap } from '../scripts/check-roadmap.js';

function validRoadmap() {
  const lines = ['# Test roadmap'];
  let id = 1;
  for (let section = 1; section <= 20; section += 1) {
    lines.push('### ' + String(section).padStart(2, '0') + ' · Domain ' + section);
    for (let item = 0; item < 50; item += 1) {
      lines.push('- [ ] **F' + String(id).padStart(4, '0') + ' —** Feature ' + id);
      id += 1;
    }
  }
  return lines.join('\n');
}

test('roadmap integrity accepts 20 domains with 50 sequential features each', () => {
  const report = inspectRoadmap(validRoadmap());
  assert.equal(report.ok, true);
  assert.equal(report.sectionCount, 20);
  assert.equal(report.featureCount, 1000);
  assert.deepEqual(report.errors, []);
});

test('roadmap integrity reports completed features in their source domains', () => {
  const source = validRoadmap()
    .replace('- [ ] **F0001 —** Feature 1', '- [x] **F0001 —** Feature 1')
    .replace('- [ ] **F0051 —** Feature 51', '- [x] **F0051 —** Feature 51');
  const report = inspectRoadmap(source);
  assert.equal(report.ok, true);
  assert.equal(report.completedCount, 2);
  assert.equal(report.sections[0].completed, 1);
  assert.equal(report.sections[0].features[0].complete, true);
  assert.equal(report.sections[1].completed, 1);
});

test('roadmap integrity reports orphan features instead of throwing', () => {
  const source = '- [ ] **F0001 —** Orphan\\n' + validRoadmap();
  const report = inspectRoadmap(source);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((message) => message.includes('outside a numbered roadmap section')));
});

test('roadmap integrity rejects missing and duplicate feature IDs', () => {
  const source = validRoadmap().replace('F0002 —', 'F0001 —').replace('F1000 —', 'F0999 —');
  const report = inspectRoadmap(source);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((message) => message.includes('Duplicate feature ID')));
  assert.ok(report.errors.some((message) => message.includes('Expected feature ID')));
});

test('roadmap integrity rejects sections with an incorrect feature count', () => {
  const source = validRoadmap().replace('- [ ] **F0001 —** Feature 1\n', '');
  const report = inspectRoadmap(source);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((message) => message.includes('contains 49 features')));
});
