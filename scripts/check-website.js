import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve('Website');
const required = ['index', 'platform', 'cli', 'install', 'downloads', 'integrations', 'security', 'docs', 'roadmap', 'community'];
const extra = ['404'];
let failed = false;
for (const page of required) {
  const file = path.join(root, `${page}.html`);
  if (!existsSync(file)) {
    process.stderr.write(`Missing page: Website/${page}.html\n`);
    failed = true;
    continue;
  }
  const html = readFileSync(file, 'utf8');
  for (const asset of ['styles.css', 'app.js', 'assets/forge-mark.svg', 'assets/social-card.svg']) {
    if (!html.includes(asset)) {
      process.stderr.write(`Website/${page}.html does not reference ${asset}\n`);
      failed = true;
    }
  }
  if (!html.includes('id="main"') || !html.includes('class="nav"') || !html.includes('property="og:image"')) {
    process.stderr.write(`Website/${page}.html is missing its shared page shell\n`);
    failed = true;
  }
  const localLinks = [...html.matchAll(/href="([^"#][^":]*)"/g)].map((match) => match[1]);
  for (const href of localLinks) {
    if (/^(mailto:|tel:|javascript:)/i.test(href)) continue;
    const pathname = href.split(/[?#]/)[0];
    if (!pathname || pathname.startsWith('/')) continue;
    if (!existsSync(path.resolve(root, pathname))) {
      process.stderr.write(`Broken local link in Website/${page}.html: ${href}\n`);
      failed = true;
    }
  }
}
for (const page of extra) {
  if (!existsSync(path.join(root, `${page}.html`))) {
    process.stderr.write(`Missing page: Website/${page}.html\n`);
    failed = true;
  }
}
const htmlFiles = readdirSync(root).filter((name) => name.endsWith('.html'));
if (htmlFiles.length !== required.length + extra.length) {
  process.stderr.write(`Expected ${required.length + extra.length} website pages; found ${htmlFiles.length}\n`);
  failed = true;
}

const downloadsHtml = readFileSync(path.join(root, 'downloads.html'), 'utf8');
for (const id of ['downloads-version', 'downloads-date', 'downloads-status', 'downloads-count', 'downloads-filter', 'downloads-search', 'downloads-refresh', 'downloads-assets']) {
  if (!downloadsHtml.includes('id="' + id + '"')) {
    process.stderr.write('Website/downloads.html is missing release catalogue control ' + id + '\\n');
    failed = true;
  }
}
if (!downloadsHtml.includes('src="downloads.js"')) {
  process.stderr.write('Website/downloads.html does not load the release catalogue.\\n');
  failed = true;
}
const downloadsScript = readFileSync(path.join(root, 'downloads.js'), 'utf8');
if (!downloadsScript.includes('api.github.com/repos/NetCore-Technologies/FORGE/releases/latest')
  || !downloadsScript.includes('browser_download_url')) {
  process.stderr.write('Website/downloads.js must load actual GitHub release assets.\\n');
  failed = true;
}

const roadmapHtml = readFileSync(path.join(root, 'roadmap.html'), 'utf8');
const roadmapRequiredIds = [
  'roadmap-total', 'roadmap-complete', 'roadmap-pending', 'roadmap-percent',
  'roadmap-search', 'roadmap-status', 'roadmap-domain', 'roadmap-reset',
  'roadmap-match-count', 'roadmap-error', 'roadmap-domains',
];
for (const id of roadmapRequiredIds) {
  if (!roadmapHtml.includes('id="' + id + '"')) {
    process.stderr.write('Website/roadmap.html is missing interactive feature explorer control ' + id + '\n');
    failed = true;
  }
}
if (!roadmapHtml.includes('src="roadmap.js"')) {
  process.stderr.write('Website/roadmap.html does not load its feature explorer.\n');
  failed = true;
}
let roadmapData;
try {
  roadmapData = JSON.parse(readFileSync(path.join(root, 'roadmap-data.json'), 'utf8'));
  const domains = Array.isArray(roadmapData.domains) ? roadmapData.domains : [];
  const features = domains.flatMap((domain) => Array.isArray(domain.features) ? domain.features : []);
  const complete = features.filter((feature) => feature.complete === true).length;
  if (roadmapData.schemaVersion !== 1 || roadmapData.totalFeatures !== 1000
    || roadmapData.completedFeatures !== complete || domains.length !== 20
    || features.length !== 1000 || domains.some((domain) => !Array.isArray(domain.features) || domain.features.length !== 50)) {
    throw new Error('Feature data must contain 20 domains, 50 features per domain and an accurate completion count.');
  }
} catch (cause) {
  process.stderr.write('Website roadmap feature data is invalid: ' + cause.message + '\n');
  failed = true;
}

if (failed) process.exitCode = 1;
else process.stdout.write(`Website checks passed for ${required.length} pages and shared assets.\n`);
