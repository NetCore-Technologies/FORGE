import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve('Website');
const required = ['index', 'platform', 'cli', 'install', 'integrations', 'security', 'docs', 'roadmap', 'community'];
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
  if (page === 'roadmap') {
    if (!html.includes('src="roadmap.js"')) {
      process.stderr.write('Website/roadmap.html must load the feature-map explorer.\\n');
      failed = true;
    }
    for (const asset of ['roadmap.js', 'roadmap-data.json']) {
      if (!existsSync(path.join(root, asset))) {
        process.stderr.write('Missing roadmap explorer asset: Website/' + asset + '\\n');
        failed = true;
      }
    }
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
const htmlFiles = readdirSync(root).filter((name) => name.endsWith('.html'));
if (htmlFiles.length !== required.length) {
  process.stderr.write(`Expected ${required.length} website pages; found ${htmlFiles.length}\n`);
  failed = true;
}
if (failed) process.exitCode = 1;
else process.stdout.write(`Website checks passed for ${required.length} pages and shared assets.\n`);
