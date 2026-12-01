import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(root, 'Website/downloads.html'), 'utf8');
const script = readFileSync(path.join(root, 'Website/downloads.js'), 'utf8');

test('downloads page exposes accessible filters backed by the official release API', () => {
  for (const id of ['downloads-status', 'downloads-filter', 'downloads-search', 'downloads-assets']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /src="downloads\.js"/);
  assert.match(script, /api\.github\.com\/repos\/NetCore-Technologies\/FORGE\/releases\/latest/);
  assert.match(script, /browser_download_url/);
  assert.match(script, /asset\.digest/);
  assert.match(script, /SHA256SUMS/);
});

test('downloads catalogue renders only release assets returned by GitHub', () => {
  assert.match(html, /actual files attached to official FORGE GitHub releases/i);
  assert.match(script, /Array\.isArray\(release\.assets\)/);
});
