import assert from 'node:assert/strict';
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'Website');
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);

const server = createServer((request, response) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname); }
  catch {
    response.writeHead(400).end('Bad request');
    return;
  }
  const file = path.resolve(root, '.' + pathname);
  if (file !== root && !file.startsWith(root + path.sep)) {
    response.writeHead(403).end('Forbidden');
    return;
  }
  try {
    if (!statSync(file).isFile()) throw new Error('Not a regular file');
    response.writeHead(200, {
      'Content-Type': contentTypes.get(path.extname(file)) || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).pipe(response);
  } catch {
    response.writeHead(404).end('Not found');
  }
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const address = server.address();
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:' + address.port + '/roadmap.html', { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.getElementById('roadmap-total')?.textContent === '1,000');

  assert.equal(await page.locator('#roadmap-domain option').count(), 21);
  assert.match(await page.locator('#roadmap-match-count').textContent(), /^Showing 1,000 of 1,000 features/);
  assert.equal(await page.locator('.roadmap-domain').count(), 20);
  assert.equal(await page.locator('#roadmap-error').isVisible(), false);

  await page.locator('#roadmap-search').fill('F0136');
  assert.match(await page.locator('#roadmap-match-count').textContent(), /^Showing 1 of 1,000 features/);
  assert.match(await page.locator('#roadmap-domains').innerText(), /F0136[\s\S]*Java Maven test adapter[\s\S]*IMPLEMENTED/);
  assert.equal(await page.locator('.roadmap-domain[open]').count(), 1);

  await page.locator('#roadmap-status').selectOption('planned');
  assert.equal(await page.locator('#roadmap-match-count').textContent(), 'Showing 0 of 1,000 features · 0 implemented in this view');
  assert.match(await page.locator('#roadmap-domains').innerText(), /No roadmap features match/);

  await page.locator('#roadmap-search').fill('');
  await page.locator('#roadmap-status').selectOption('all');
  await page.locator('#roadmap-domain').selectOption('3');
  assert.match(await page.locator('#roadmap-match-count').textContent(), /^Showing 50 of 1,000 features/);
  assert.equal(await page.locator('.roadmap-domain').count(), 1);

  await page.locator('#roadmap-reset').click();
  assert.match(await page.locator('#roadmap-match-count').textContent(), /^Showing 1,000 of 1,000 features/);
  assert.equal(await page.locator('#roadmap-domain').inputValue(), 'all');
  assert.deepEqual(pageErrors, []);

  process.stdout.write('Website roadmap explorer passed: 1,000 features, 20 domains, search, status and domain filters.\n');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
