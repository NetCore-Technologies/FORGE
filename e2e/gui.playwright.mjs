import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const project = await mkdtemp(path.join(os.tmpdir(), 'forge-browser-e2e-'));
await mkdir(path.join(project, '.forge'));
await writeFile(path.join(project, 'package.json'), JSON.stringify({
  name: 'forge-browser-fixture',
  version: '1.2.3',
  scripts: { lint: 'node -e "process.exit(0)"', test: 'node -e "process.exit(0)"', audit: 'node -e "process.exit(0)"' },
  dependencies: { example: '^1.0.0' },
}));
await writeFile(path.join(project, 'pyproject.toml'), '[project]\nname = "fixture"\n');
await writeFile(path.join(project, 'app.ts'), 'export const value: number = 1;');
await writeFile(path.join(project, 'app.js'), 'export const value = 1;');
await writeFile(path.join(project, 'Main.java'), 'class Main {}');
await writeFile(path.join(project, 'lib.rs'), 'pub fn value() -> i32 { 1 }');
await writeFile(path.join(project, 'app.css'), 'body { margin: 0; }');
await writeFile(path.join(project, 'index.html'), '<!doctype html>');
await writeFile(path.join(project, 'check.sh'), '#!/usr/bin/env bash\necho ok\n');
await writeFile(path.join(project, 'View.vue'), '<template><div /></template>');

await writeFile(path.join(project, '.forge', 'policy.json'), JSON.stringify({
  version: 2, default: 'deny', allow: ['filesystem.read'], deny: [],
}));
await writeFile(path.join(project, '.forge', 'events.jsonl'), [
  JSON.stringify({ id: 'browser-verification-1', timestamp: new Date().toISOString(), type: 'verification', status: 'passed', checks: [{ name: 'node:test', status: 'passed' }] }),
  JSON.stringify({ id: 'browser-guard-1', timestamp: new Date().toISOString(), type: 'guard-decision', status: 'deny', tool: 'network.fetch' }),
].join('\n') + '\n');

const child = spawn(process.execPath, [path.resolve('bin/forge.js'), 'gui', project, '--port', '0'], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
});
let stdout = '';
let stderr = '';
child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
let browser;
try {
  let url;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const match = stdout.match(/http:\/\/127\.0\.0\.1:\d+\//);
    if (match) { url = match[0]; break; }
    if (child.exitCode !== null) throw new Error(`FORGE GUI exited early: ${stderr}`);
    await delay(250);
  }
  assert.ok(url, `FORGE GUI did not start: ${stderr}`);
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const failures = [];
  const verificationResponses = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('response', (response) => {
    if (new URL(response.url()).pathname.startsWith('/api/verification-runs')) {
      verificationResponses.push({
        method: response.request().method(),
        path: new URL(response.url()).pathname,
        status: response.status(),
      });
    }
  });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.locator('.brand').waitFor();
  await page.locator('#project-name').waitFor();
  assert.equal(await page.locator('#project-name').textContent(), 'forge-browser-fixture');
  assert.equal(await page.locator('#ready-count').textContent(), '0/9');
  assert.equal(await page.locator('#git-state').textContent(), 'GIT UNAVAILABLE');
  const toolchains = await page.locator('#toolchains').innerText();
  assert.match(toolchains, /Node\.js/);
  assert.match(toolchains, /Python/);
  assert.match(toolchains, /TypeScript/);
  assert.match(toolchains, /JavaScript/);
  assert.match(toolchains, /Java/);
  assert.match(toolchains, /Rust/);
  assert.match(toolchains, /CSS/);
  assert.match(toolchains, /HTML/);
  assert.match(toolchains, /Shell/);
  assert.match(toolchains, /Other/);
  await page.locator('#language-search').fill('TypeScript');
  await page.locator('#toolchains').getByText('TypeScript', { exact: true }).waitFor();
  assert.match(await page.locator('#language-count').textContent(), /^1 of /);
  assert.doesNotMatch(await page.locator('#toolchains').innerText(), /Java|Rust/);
  await page.locator('#language-search').fill('');
  await page.locator('#language-group').selectOption('compiled');
  const compiledLanguages = await page.locator('#toolchains').innerText();
  assert.match(compiledLanguages, /Java/);
  assert.match(compiledLanguages, /Rust/);
  assert.doesNotMatch(compiledLanguages, /TypeScript|CSS|HTML/);
  await page.locator('#language-reset').click();
  assert.match(await page.locator('#language-count').textContent(), /^\d+ of \d+ detected language/);
  assert.equal(await page.locator('#language-group').inputValue(), 'all');
  await page.locator('#policy-result > span').getByText('ALLOW', { exact: true }).waitFor();
  assert.match(await page.locator('#allow-rules').innerText(), /filesystem\.read/);
  await page.locator('#policy-tool').fill('network.fetch');
  await page.locator('#policy-evaluate').click();
  await page.locator('#policy-result > span').getByText('DENY', { exact: true }).waitFor();
  await page.locator('#plan-summary').waitFor();
  assert.match(await page.locator('#plan-summary').textContent(), /standard profile · no commands executed/);
  assert.match(await page.locator('#plan-steps').innerText(), /node:test/);
  await page.locator('#plan-profile').selectOption('release');
  await page.locator('#plan-steps').getByText('node:audit').waitFor();
  assert.match(await page.locator('#plan-summary').textContent(), /release profile · no commands executed/);
  await page.locator('#plan-timeout').fill('300');
  await page.locator('#plan-retries').fill('2');
  await page.locator('#plan-only').fill('node:test,node:audit');
  await page.locator('#preview-plan').click();
  await page.locator('#plan-summary').getByText('2 planned check(s)').waitFor();
  const selectedPlanText = await page.locator('#plan-steps').innerText();
  assert.match(selectedPlanText, /node:test/);
  assert.match(selectedPlanText, /node:audit/);
  assert.doesNotMatch(selectedPlanText, /node:lint/);
  assert.match(await page.locator('#plan-execute-command').textContent(), /--timeout 300 --retries 2 --only node:test,node:audit/);
  await page.locator('#plan-profile').selectOption('quick');
  await page.locator('#plan-timeout').fill('30');
  await page.locator('#plan-retries').fill('0');
  await page.locator('#plan-only').fill('node:test');
  await page.locator('#preview-plan').click();
  await page.locator('#run-verification').waitFor({ state: 'visible' });
  await page.locator('#run-verification').click();
  let runState = null;
  try {
    const stateHandle = await page.waitForFunction(() => {
      const status = document.querySelector('#run-status')?.textContent?.trim();
      return ['PASSED', 'FAILED', 'ERROR', 'CANCELLED', 'NOT STARTED'].includes(status) ? status : null;
    }, null, { timeout: 20000 });
    runState = await stateHandle.jsonValue();
  } catch {
    throw new Error([
      'Control Center verification did not reach a terminal state.',
      'Status: ' + await page.locator('#run-status').textContent(),
      'Detail: ' + await page.locator('#run-detail').textContent(),
      'Checks: ' + await page.locator('#run-checks').innerText(),
      'Responses: ' + JSON.stringify(verificationResponses),
      'Page errors: ' + JSON.stringify(failures),
    ].join('\\n'));
  }
  assert.equal(runState, 'PASSED', [
    'Control Center verification did not pass.',
    'Detail: ' + await page.locator('#run-detail').textContent(),
    'Checks: ' + await page.locator('#run-checks').innerText(),
    'Responses: ' + JSON.stringify(verificationResponses),
  ].join('\\n'));
  await page.waitForFunction(() => document.querySelector('#run-detail')?.textContent?.includes('EVIDENCE SAVED'));
  assert.equal(await page.locator('#run-count').textContent(), '1/1');
  assert.match(await page.locator('#run-checks').innerText(), /node:test/);
  assert.match(await page.locator('#run-checks').innerText(), /PASSED/);
  assert.equal(await page.locator('#cancel-verification').isDisabled(), true);
  await page.waitForFunction(() => document.querySelector('#activity-count')?.textContent === '3 of 3 recent events');
  assert.equal(await page.locator('#activity-count').textContent(), '3 of 3 recent events');
  await page.locator('#activity-filter').selectOption('guard-decision');
  assert.equal(await page.locator('#activity-count').textContent(), '1 of 3 recent events');
  await page.locator('#activity-search').fill('network.fetch');
  assert.match(await page.locator('#activity-list').innerText(), /network\.fetch/);
  await page.locator('[data-nav="planner"]').click();
  await page.locator('[data-nav="planner"].active').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-nav="activity"]').waitFor({ state: 'visible' });
  await page.locator('[data-nav="activity"]').click();
  await page.locator('[data-nav="activity"].active').waitFor();
  assert.deepEqual(failures, []);
  process.stdout.write('Playwright Control Center E2E passed.\n');
} finally {
  if (browser) await browser.close();
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  await rm(project, { recursive: true, force: true });
}
