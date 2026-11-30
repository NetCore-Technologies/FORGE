import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const candidates = [
  'README.md', 'ROADMAP.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md',
  'ACCESSIBILITY.md', 'docs', '.github/ISSUE_TEMPLATE',
];
const markdown = [];
function collect(relativeDirectory) {
  const absolute = path.join(root, relativeDirectory);
  let entries;
  try { entries = readdirSync(absolute, { withFileTypes: true }); }
  catch { return; }
  for (const entry of entries) {
    const relative = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) collect(relative);
    else if (entry.isFile() && entry.name.endsWith('.md')) markdown.push(relative);
  }
}
for (const item of candidates) {
  const target = path.join(root, item);
  try {
    if (statSync(target).isDirectory()) collect(item);
    else if (item.endsWith('.md')) markdown.push(item);
  } catch { /* optional docs paths are covered by normal repository checks */ }
}
const failures = [];
const pattern = /\[[^\]]*\]\(([^)\s]+)(?:\s+[^)]*)?\)/g;
for (const file of markdown) {
  const source = readFileSync(path.join(root, file), 'utf8');
  for (const match of source.matchAll(pattern)) {
    const href = match[1].replace(/^<|>$/g, '');
    if (!href || href.startsWith('#') || /^(?:https?:|mailto:|tel:|data:)/i.test(href)) continue;
    let pathname;
    try { pathname = decodeURIComponent(href.split(/[?#]/, 1)[0]); }
    catch { failures.push(file + ': invalid URL encoding in ' + href); continue; }
    if (!pathname) continue;
    const resolved = path.resolve(path.dirname(path.join(root, file)), pathname);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      failures.push(file + ': link escapes repository root: ' + href);
      continue;
    }
    try { statSync(resolved); }
    catch { failures.push(file + ': missing local link: ' + href); }
  }
}
if (failures.length) {
  process.stderr.write(failures.join('\n') + '\n');
  process.exitCode = 1;
} else {
  process.stdout.write('Documentation links checked across ' + markdown.length + ' Markdown files.\n');
}
