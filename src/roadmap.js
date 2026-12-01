import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROADMAP_FILE = fileURLToPath(new URL('../docs/ROADMAP.md', import.meta.url));
const MAX_ROADMAP_BYTES = 2 * 1024 * 1024;

function readCanonicalRoadmap() {
  const descriptor = openSync(ROADMAP_FILE,
    constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = fstatSync(descriptor);
    const current = lstatSync(ROADMAP_FILE);
    if (!opened.isFile() || current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino
      || opened.size > MAX_ROADMAP_BYTES) {
      throw new Error('The canonical roadmap must be a regular file no larger than 2 MiB.');
    }
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino
      || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || bytes.length !== after.size) {
      throw new Error('The canonical roadmap changed or exceeded its read limit.');
    }
    return bytes.toString('utf8');
  } finally {
    closeSync(descriptor);
  }
}

function parseCanonicalRoadmap(source) {
  const domains = [];
  let current = null;
  for (const line of source.split(/\r?\n/)) {
    const heading = line.match(/^### (\d{2}) · (.+)$/);
    if (heading) {
      current = { number: Number(heading[1]), title: heading[2], features: [] };
      domains.push(current);
      continue;
    }
    const feature = line.match(/^- \[([ x])\] \*\*F(\d{4}) —\*\* (.+)$/);
    if (!feature) continue;
    if (!current) throw new Error('A roadmap feature appears outside a numbered domain.');
    current.features.push({
      id: Number(feature[2]), featureId: 'F' + feature[2],
      complete: feature[1] === 'x', title: feature[3],
    });
  }
  const features = domains.flatMap((domain) => domain.features);
  if (domains.length !== 20 || features.length !== 1000
    || domains.some((domain, index) => domain.number !== index + 1 || domain.features.length !== 50)
    || features.some((feature, index) => feature.id !== index + 1 || !feature.title.trim())) {
    throw new Error('The canonical roadmap failed its 20-domain, 1,000-feature integrity checks.');
  }
  return { domains, features };
}

export function readProductRoadmap(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('Roadmap filters must be an options object.');
  }
  const query = options.query === undefined ? '' : options.query;
  const status = options.status === undefined ? 'all' : options.status;
  const domain = options.domain === undefined ? null : options.domain;
  const limit = options.limit === undefined ? 1000 : options.limit;
  if (typeof query !== 'string' || query.length > 160) throw new TypeError('query must be a string no longer than 160 characters.');
  if (!['all', 'complete', 'planned'].includes(status)) throw new TypeError('status must be all, complete or planned.');
  if (domain !== null && (!Number.isSafeInteger(domain) || domain < 1 || domain > 20)) throw new TypeError('domain must be a whole number from 1 to 20.');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new TypeError('limit must be a whole number from 1 to 1000.');

  const { domains, features } = parseCanonicalRoadmap(readCanonicalRoadmap());
  const normalizedQuery = query.trim().toLowerCase();
  const matches = [];
  for (const group of domains) {
    if (domain !== null && group.number !== domain) continue;
    for (const feature of group.features) {
      if (status === 'complete' && !feature.complete) continue;
      if (status === 'planned' && feature.complete) continue;
      if (normalizedQuery && !(feature.featureId + ' ' + feature.title).toLowerCase().includes(normalizedQuery)) continue;
      matches.push({ ...feature, domain: group.number, domainTitle: group.title });
    }
  }
  const selected = matches.slice(0, limit);
  const selectedDomains = [];
  const groups = new Map();
  for (const feature of selected) {
    let group = groups.get(feature.domain);
    if (!group) {
      group = { number: feature.domain, title: feature.domainTitle, features: [] };
      groups.set(feature.domain, group);
      selectedDomains.push(group);
    }
    group.features.push({
      id: feature.id, featureId: feature.featureId,
      complete: feature.complete, title: feature.title,
    });
  }
  const completedFeatures = features.filter((feature) => feature.complete).length;
  return {
    schemaVersion: 1, totalFeatures: features.length, completedFeatures,
    plannedFeatures: features.length - completedFeatures, matchedFeatures: matches.length,
    returnedFeatures: selected.length, truncated: selected.length < matches.length,
    filters: { query, status, domain, limit }, domains: selectedDomains,
  };
}
