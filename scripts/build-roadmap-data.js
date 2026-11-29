import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectRoadmap } from './check-roadmap.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(root, 'docs', 'ROADMAP.md'), 'utf8');
const report = inspectRoadmap(source);
if (!report.ok) {
  process.stderr.write(report.errors.join('\n') + '\n');
  process.exitCode = 1;
} else {
  const data = {
    schemaVersion: 1,
    totalFeatures: report.featureCount,
    completedFeatures: report.completedCount,
    domains: report.sections.map(({ number, title, features }) => ({ number, title, features })),
  };
  const destination = path.join(root, 'Website', 'roadmap-data.json');
  writeFileSync(destination, JSON.stringify(data, null, 2) + '\n', { mode: 0o644 });
  process.stdout.write('Generated ' + data.totalFeatures + ' roadmap features across '
    + data.domains.length + ' domains (' + data.completedFeatures + ' complete).\n');
}
