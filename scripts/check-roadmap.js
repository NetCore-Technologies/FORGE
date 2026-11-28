import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function inspectRoadmap(source) {
  const errors = [];
  const sections = [];
  const features = [];
  let currentSection = -1;

  for (const line of source.split(/\r?\n/)) {
    const heading = line.match(/^### (\d{2}) · (.+)$/);
    if (heading) {
      currentSection = sections.length;
      sections.push({ number: Number(heading[1]), title: heading[2], count: 0 });
      continue;
    }
    const feature = line.match(/^- \[([ x])\] \*\*F(\d{4}) —\*\* (.+)$/);
    if (feature) {
      if (currentSection === -1) errors.push('A feature appears outside a numbered roadmap section.');
      else sections[currentSection].count += 1;
      features.push({ id: Number(feature[2]), complete: feature[1] === 'x', title: feature[3] });
    }
  }

  if (sections.length !== 20) errors.push('Expected 20 roadmap sections; found ' + sections.length + '.');
  sections.forEach((section, index) => {
    if (section.number !== index + 1) errors.push('Roadmap section numbering is discontinuous at ' + section.title + '.');
    if (section.count !== 50) errors.push('Section ' + section.number + ' contains ' + section.count + ' features; expected 50.');
  });
  if (features.length !== 1000) errors.push('Expected 1,000 feature rows; found ' + features.length + '.');
  const seen = new Set();
  features.forEach((feature, index) => {
    const padded = String(feature.id).padStart(4, '0');
    if (seen.has(feature.id)) errors.push('Duplicate feature ID F' + padded + '.');
    seen.add(feature.id);
    if (feature.id !== index + 1) errors.push('Expected feature ID F' + String(index + 1).padStart(4, '0') + ' at position ' + (index + 1) + '; found F' + padded + '.');
    if (!feature.title.trim()) errors.push('Feature F' + padded + ' has no description.');
  });
  return { ok: errors.length === 0, featureCount: features.length, sectionCount: sections.length, errors };
}

function run() {
  const file = path.resolve(process.cwd(), 'ROADMAP.md');
  const report = inspectRoadmap(readFileSync(file, 'utf8'));
  if (!report.ok) {
    process.stderr.write(report.errors.join('\n') + '\n');
    process.exitCode = 1;
  } else {
    process.stdout.write('Roadmap integrity passed: ' + report.sectionCount + ' domains, ' + report.featureCount + ' unique feature IDs.\n');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
