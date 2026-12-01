import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const project = await mkdtemp(path.join(os.tmpdir(), 'forge-browser-e2e-'));
const canonicalRoadmap = await readFile(path.resolve('docs/ROADMAP.md'), 'utf8');
const canonicalCompletedFeatureCount = canonicalRoadmap.split(String.fromCharCode(10))
  .filter((line) => line.startsWith('- [x] **F')).length;
async function existingRunIds(page) {
  return page.evaluate(async () => {
    const response = await fetch('/api/verification-runs', { cache: 'no-store' });
    if (!response.ok) throw new Error('Unable to inspect active FORGE runs.');
    const payload = await response.json();
    return (payload.runs || []).map((run) => run.id);
  });
}

async function waitForAdditionalTerminalRun(page, previousIds) {
  const deadline = Date.now() + 30000;
  let lastObserved = [];
  while (Date.now() < deadline) {
    const snapshot = await page.evaluate(async (knownIds) => {
      const response = await fetch('/api/verification-runs', { cache: 'no-store' });
      if (!response.ok) return { error: 'HTTP ' + response.status, runs: [] };
      const payload = await response.json();
      const runs = Array.isArray(payload.runs) ? payload.runs : [];
      const completed = runs.find((run) => (
        !knownIds.includes(run.id)
        && ['passed', 'failed', 'cancelled', 'error'].includes(run.status)
        && typeof run.traceId === 'string'
      ));
      return {
        completed: completed || null,
        runs: runs.slice(0, 5).map((run) => ({
          id: run.id,
          status: run.status,
          traceId: run.traceId || null,
          completedAt: run.completedAt || null,
        })),
      };
    }, previousIds);
    lastObserved = snapshot.runs || [];
    if (snapshot.completed) return snapshot.completed;
    await page.waitForTimeout(250);
  }
  throw new Error('No new terminal execution appeared within 30 seconds. Last observed runs: '
    + JSON.stringify(lastObserved));
}

const authDirectory = path.join(project, '.forge-control-center-auth');
await mkdir(path.join(project, '.forge'), { recursive: true });
await writeFile(path.join(project, 'package.json'), JSON.stringify({
  name: 'forge-browser-fixture',
  version: '1.2.3',
  scripts: {
    lint: 'node -e "const fs=require(\'node:fs\');process.exit(fs.existsSync(\'forge-pre-hook.marker\')?0:1)"',
    test: 'node -e "process.exit(0)"',
    build: 'node -e "process.exit(0)"',
    'prepare:verification': 'node -e "require(\'node:fs\').writeFileSync(\'forge-pre-hook.marker\',\'ready\')"',
    'cleanup:verification': 'node -e "require(\'node:fs\').writeFileSync(\'forge-post-hook.marker\',\'done\')"',
  },
  forge: {
    verification: { requireApproval: true },
    hooks: {
      preVerification: ['prepare:verification'],
      postVerification: ['cleanup:verification'],
    },
  },
}));
await writeFile(path.join(project, 'README.md'), '# FORGE browser fixture\n');
await writeFile(path.join(project, 'pyproject.toml'), '[project]\nname = "fixture"\n');
await writeFile(path.join(project, 'app.ts'), 'export const value: number = 1;');
await writeFile(path.join(project, '.forge', 'policy.json'), JSON.stringify({
  version: 2, default: 'deny', allow: ['filesystem.read'], deny: [],
}));
await writeFile(path.join(project, '.forge', 'events.jsonl'), '');

const child = spawn(process.execPath, [path.resolve('bin/forge.js'), 'gui', project, '--port', '0'], {
  cwd: process.cwd(),
  env: { ...process.env, FORGE_DATA_DIR: authDirectory },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let stdout = '';
let stderr = '';
child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
let browser;
try {
  let url;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const match = stdout.match(/http:\/\/127\.0\.0\.1:\d+\//);
    if (match) { url = match[0]; break; }
    if (child.exitCode !== null) throw new Error('FORGE GUI exited early: ' + stderr);
    await delay(250);
  }
  assert.ok(url, 'FORGE GUI did not start: ' + stderr);

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const failures = [];
  const credentialResponses = [];
  const expectedAuthUnauthorizedResponses = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('response', (response) => {
    const url = new URL(response.url());
    const isExpectedSessionProbe = url.pathname === '/api/auth/me'
      || (url.pathname.startsWith('/api/verification-runs/')
        && /^[0-9a-f-]{36}$/.test(url.pathname.slice('/api/verification-runs/'.length)));
    if (url.pathname.startsWith('/api/') && response.status() === 401 && isExpectedSessionProbe) {
      expectedAuthUnauthorizedResponses.push(url.pathname);
    } else if (url.pathname.startsWith('/api/') && response.status() >= 400) {
      failures.push('api: ' + response.status() + ' ' + url.pathname);
    }
    if (url.pathname.startsWith('/api/credentials')) credentialResponses.push({ url: url.pathname, status: response.status() });
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      const output = message.text();
      if (output.includes('401 (Unauthorized)') && expectedAuthUnauthorizedResponses.length) {
        expectedAuthUnauthorizedResponses.shift();
        return;
      }
      failures.push('console: ' + output);
    }
  });
  page.on('dialog', async (dialog) => {
    if (dialog.type() === 'confirm') await dialog.accept();
    else await dialog.dismiss();
  });

  await page.goto(url, { waitUntil: 'networkidle' });
  await page.locator('#setup-view').waitFor({ state: 'visible' });
  await page.locator('#setup-step-title').getByText('Your profile').waitFor();
  await page.locator('#setup-form [name="displayName"]').fill('FORGE Browser Owner');
  await page.locator('#setup-form [name="username"]').fill('browser-owner');
  await page.locator('[data-onboarding-step="0"] [data-onboarding-next]').click();
  await page.locator('#setup-step-title').getByText('Choose your workspace').waitFor();
  await page.locator('#setup-form [name="workspacePath"]').fill(project);
  await page.locator('#setup-workspace-browse').click();
  await page.locator('.folder-modal').waitFor();
  assert.match(await page.locator('.folder-current code').textContent(), /forge-browser-e2e-/);
  await page.locator('.folder-modal [data-action="browse-select"]').click();
  await page.waitForFunction(() => document.querySelector('#dialog-root')?.childElementCount === 0);
  assert.equal(await page.locator('#setup-form [name="workspacePath"]').inputValue(), project);
  await page.locator('[data-onboarding-step="1"] [data-onboarding-next]').click();
  await page.locator('#setup-step-title').getByText('Protect your account').waitFor();
  await page.locator('#setup-form [name="password"]').fill('browser-test-password-strong');
  await page.locator('#setup-form [name="confirmPassword"]').fill('browser-test-password-strong');
  await page.locator('[data-onboarding-step="2"] [data-onboarding-next]').click();
  await page.locator('#setup-step-title').getByText('Make it yours').waitFor();
  await page.locator('#setup-form [name="theme"]').selectOption('afternoon');
  await page.locator('#setup-form [name="afternoonStart"]').fill('13:15');
  await page.locator('#setup-form [name="sessionTimeoutMinutes"]').selectOption('60');
  await page.locator('#setup-form button[type="submit"]').click();

  await page.locator('#app-shell').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(() => {
    const content = document.querySelector('#page-content');
    return Boolean(content && (content.querySelector('.project-strip') || content.querySelector('.page-heading h1')?.textContent.includes('could not load')));
  }, null, { timeout: 15000 });
  if (!(await page.locator('.project-strip').count())) {
    throw new Error('Overview failed to load after setup: '
      + await page.locator('#page-content').innerText()
      + '\\nChild exit code: ' + child.exitCode
      + '\\nServer stdout:\\n' + stdout
      + '\\nServer stderr:\\n' + stderr
      + '\\nAPI and browser failures: ' + failures.join(' | '));
  }
  assert.equal(await page.locator('.project-info strong').textContent(), 'forge-browser-fixture');
  assert.equal(await page.locator('#sidebar-user').textContent(), 'FORGE BROWSER OWNER');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'afternoon');

  // The unified command palette searches the real route catalog and supports keyboard execution.
  await page.locator('#command-palette-toggle').click();
  await page.locator('#command-palette').waitFor({ state: 'visible' });
  await page.locator('#command-palette-search').fill('roadmap');
  await page.locator('#command-palette-results [data-command-id="roadmap"]').click();
  await page.waitForURL('**/roadmap');
  await page.locator('.page-heading h1').getByText('The FORGE roadmap', { exact: false }).waitFor();

  await page.keyboard.press('Control+k');
  await page.locator('#command-palette').waitFor({ state: 'visible' });
  await page.locator('#command-palette-search').fill('model evaluation');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/evaluation');
  await page.locator('.page-heading h1').getByText('Model evaluation lab', { exact: false }).waitFor();

  await page.keyboard.press('Control+k');
  await page.locator('#command-palette').waitFor({ state: 'visible' });
  await page.locator('#command-palette-search').fill('refresh current');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/evaluation');

  // The shortcut guide is reachable from the keyboard and the command palette.
  await page.locator('#command-palette').waitFor({ state: 'hidden' });
  await page.keyboard.press('Shift+/');
  await page.locator('#keyboard-shortcuts').waitFor({ state: 'visible' });
  await page.locator('#keyboard-shortcuts-title').getByText('Keyboard shortcuts').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#keyboard-shortcuts').waitFor({ state: 'hidden' });
  await page.keyboard.press('Control+k');
  await page.locator('#command-palette').waitFor({ state: 'visible' });
  await page.locator('#command-palette-search').fill('keyboard shortcuts');
  await page.keyboard.press('Enter');
  await page.locator('#keyboard-shortcuts').waitFor({ state: 'visible' });
  await page.locator('#keyboard-shortcuts-close').click();
  await page.locator('#keyboard-shortcuts').waitFor({ state: 'hidden' });

  // Each product area is a distinct browser route, not an anchor lower on one page.
  const routes = [
    ['/readiness', 'Readiness overview'],
    ['/roadmap', 'The FORGE roadmap'],
    ['/planner', 'Plan before you run.'],
    ['/profiles', 'Save the way your team verifies.'],
    ['/execution', 'Execution engine'],
    ['/traces', 'Trace explorer'],
    ['/deployments', 'Release readiness dashboard'],
    ['/guardrails', 'Guardrails'],
    ['/activity', 'Activity'],
    ['/files', 'Workspace files'],
    ['/scripts', 'Project scripts'],
    ['/cli', 'CLI commands'],
    ['/python', 'Python SDK'],
    ['/assistant', 'Inference & assistant'],
    ['/evaluation', 'Model evaluation lab'],
    ['/installations', 'Installations'],
    ['/credentials', 'Credential vault'],
    ['/settings', 'Settings & account'],
  ];
  for (const [route, heading] of routes) {
    await page.locator('a[data-route="' + route + '"]').first().click();
    await page.waitForURL('**' + route);
    await page.locator('.page-heading h1').getByText(heading, { exact: false }).waitFor();
  }


  // GitHub status is fetched only on explicit refresh and degrades cleanly without an origin.
  await page.locator('a[data-route="/deployments"]').first().click();
  await page.waitForURL('**/deployments');
  await page.locator('.deployment-hero').waitFor();
  assert.equal(await page.locator('.target-readiness-card').count(), 4);
  for (const heading of [
    'Local release candidate',
    'Recent local candidates',
    'Deployment target matrix',
    'Release gate status',
    'APT archive status',
    'Rollback & promotion',
  ]) {
    await page.locator('#page-content').getByText(heading, { exact: true }).first().waitFor();
  }
  await page.locator('#page-content').getByText('Dependency lockfile integrity', { exact: true }).first().waitFor();
  assert.match(await page.locator('.deployment-hero').innerText(), /Public promotion is currently blocked|Ready for human review/);
  await page.locator('[data-action="refresh-github-deployments"]').click();
  await page.getByText('GitHub deployment history unavailable', { exact: false }).waitFor();
  await page.getByText('No recent workflow runs', { exact: false }).waitFor();

  // A saved profile can be created, edited, executed with its worker limit,
  // and deleted through the real authenticated multi-page Control Center.
  await page.locator('a[data-route="/profiles"]').first().click();
  await page.waitForURL('**/profiles');
  await page.locator('#execution-profile-form').waitFor();
  await page.locator('#execution-profile-form [name="name"]').fill('pre-merge');
  await page.locator('#execution-profile-form [name="description"]').fill('Browser-tested reusable checks');
  await page.locator('#execution-profile-form [name="profile"]').selectOption('quick');
  await page.locator('#execution-profile-form [name="timeoutSeconds"]').fill('30');
  await page.locator('#execution-profile-form [name="retries"]').fill('1');
  await page.locator('#execution-profile-form [name="concurrency"]').fill('2');
  await page.locator('#execution-profile-form button[type="submit"]').click();
  const savedProfile = page.locator('.profile-row').filter({ hasText: 'pre-merge' });
  await savedProfile.waitFor();
  assert.match(await savedProfile.innerText(), /2 worker\(s\)/);
  await savedProfile.locator('[data-action="edit-profile"]').click();
  assert.equal(await page.locator('#execution-profile-form [name="name"]').inputValue(), 'pre-merge');
  assert.equal(await page.locator('#execution-profile-form [name="concurrency"]').inputValue(), '2');
  await page.locator('#execution-profile-form [name="concurrency"]').fill('3');
  await page.locator('#execution-profile-form [name="description"]').fill('Updated browser-tested checks');
  await page.locator('#execution-profile-form button[type="submit"]').click();
  await page.waitForFunction(() => {
    const row = [...document.querySelectorAll('.profile-row')].find((item) => item.textContent.includes('pre-merge'));
    return Boolean(row && row.textContent.includes('3 worker(s)'));
  });
  const runsBeforeSavedProfile = await existingRunIds(page);
  await page.locator('.profile-row').filter({ hasText: 'pre-merge' }).locator('[data-action="run-profile"]').click();
  await page.waitForURL('**/execution');
  const savedProfileRun = await waitForAdditionalTerminalRun(page, runsBeforeSavedProfile);
  assert.equal(savedProfileRun.status, 'passed', JSON.stringify(savedProfileRun));
  assert.equal(savedProfileRun.profile, 'saved:pre-merge');
  assert.equal(savedProfileRun.concurrency, 3);
  assert.equal(savedProfileRun.approval.actor, 'browser-owner');
  assert.equal(savedProfileRun.approval.method, 'control-center');
  await page.locator('a[data-route="/profiles"]').first().click();
  await page.waitForURL('**/profiles');
  await page.locator('.profile-row').filter({ hasText: 'pre-merge' }).locator('[data-action="delete-profile"]').click();
  await page.getByText('No saved profiles yet', { exact: false }).waitFor();

  // The local roadmap page shares the canonical 1,000-feature API and filters.
  await page.locator('a[data-route="/roadmap"]').first().click();
  await page.waitForURL('**/roadmap');
  await page.locator('#roadmap-total').waitFor();
  assert.equal(await page.locator('.roadmap-feature').count(), 1000);
  assert.equal(await page.locator('.roadmap-feature.is-complete').count(), canonicalCompletedFeatureCount);
  await page.locator('#roadmap-search').fill('F0136');
  await page.waitForFunction(() => document.querySelector('#roadmap-match-count')?.textContent.includes('1 of 1'));
  await page.locator('[data-feature-id="F0136"]').waitFor();
  assert.equal(await page.locator('.roadmap-feature').count(), 1);
  assert.match(await page.locator('[data-feature-id="F0136"]').innerText(), /Java Maven test adapter/);
  await page.locator('#roadmap-status').selectOption('planned');
  await page.waitForFunction(() => document.querySelector('#roadmap-match-count')?.textContent.includes('0 of 0'));
  await page.locator('[data-action="reset-roadmap"]').click();
  await page.waitForFunction(() => document.querySelector('#roadmap-match-count')?.textContent.includes('1000 of 1000'));
  assert.equal(await page.locator('.roadmap-feature').count(), 1000);

  // The local encrypted credential vault requires owner re-authentication for every operation.
  await page.locator('a[data-route="/credentials"]').click();
  await page.locator('#credential-unlock-form').waitFor();
  await page.locator('#credential-unlock-form [name="currentPassword"]').fill('browser-test-password-strong');
  await page.locator('#credential-unlock-form button[type="submit"]').click();
  await page.waitForTimeout(1200);
  if (!(await page.locator('#credential-form').count())) {
    throw new Error('Credential vault unlock failed: '
      + (await page.locator('#page-content').innerText().catch(() => '(page content missing)'))
      + '\\nCredential API responses: ' + JSON.stringify(credentialResponses)
      + '\\nBrowser errors: ' + failures.join(' | ')
      + '\\nURL: ' + page.url()
      + '\\nServer stderr:\\n' + stderr);
  }
  await page.locator('#credential-form [name="label"]').fill('Browser E2E token');
  await page.locator('#credential-form [name="username"]').fill('forge-e2e');
  await page.locator('#credential-form [name="secret"]').fill('browser-e2e-secret-value');
  await page.locator('#credential-form [name="notes"]').fill('Temporary browser test credential');
  await page.locator('#credential-form button[type="submit"]').click();
  await page.getByText('Browser E2E token', { exact: true }).waitFor();
  await page.locator('[data-action="reveal-credential"]').click();
  await page.getByText('browser-e2e-secret-value', { exact: true }).waitFor();
  await page.locator('[data-action="hide-credential"]').click();
  await page.locator('[data-action="delete-credential"]').click();
  await page.getByText('Vault is empty', { exact: true }).waitFor();
  await page.locator('[data-action="lock-vault"]').click();
  await page.locator('#credential-unlock-form').waitFor();

  // Local profile and settings update the running session.
  await page.locator('a[data-route="/settings"]').click();
  await page.waitForURL('**/settings');
  await page.locator('#profile-form [name="displayName"]').fill('FORGE Browser Maintainer');
  await page.locator('#profile-form button[type="submit"]').click();
  await page.waitForFunction(() => document.querySelector('#sidebar-user')?.textContent === 'FORGE BROWSER MAINTAINER');

  // Settings persist and apply. Theme button cycles morning, afternoon and evening palettes.
  await page.locator('#settings-form [name="theme"]').selectOption('evening');
  const settingsSaveResponse = page.waitForResponse((response) => (
    new URL(response.url()).pathname === '/api/settings'
    && response.request().method() === 'PUT'
  ));
  await page.locator('#settings-form button[type="submit"]').click();
  const settingsResponse = await settingsSaveResponse;
  const settingsPayload = await settingsResponse.json();
  assert.equal(settingsResponse.status(), 200,
    'Settings save failed: ' + JSON.stringify(settingsPayload));
  assert.equal(settingsPayload.settings?.theme, 'evening',
    'Settings API did not persist the selected theme: ' + JSON.stringify(settingsPayload));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'evening');
  await page.locator('#theme-toggle').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'morning');
  await page.locator('#theme-toggle').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'afternoon');
  await page.locator('#theme-toggle').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'evening');
  await page.locator('#settings-form [name="theme"]').selectOption('auto');
  await page.locator('#settings-form button[type="submit"]').click();

  // Workspace file editing is review-first, version-checked and separately confirmed.
  await page.locator('a[data-route="/files"]').click();
  await page.locator('#file-editor').waitFor();
  assert.match(await page.locator('.file-editor-header').innerText(), /README.md/);
  await page.locator('#file-editor').fill('# Edited through the FORGE Control Center\n');
  await page.locator('#preview-file').click();
  await page.locator('.file-diff').waitFor();
  assert.match(await page.locator('.file-diff').innerText(), /Edited through the FORGE Control Center/);
  await page.locator('#save-file').waitFor({ state: 'visible' });
  await page.locator('#save-file').click();
  await page.waitForFunction(() => document.querySelector('#file-editor')?.value === '# Edited through the FORGE Control Center\n');

  // Guardrail edits update the policy file and evaluate through the same policy module.
  await page.locator('a[data-route="/guardrails"]').click();
  await page.locator('#policy-rule-form [name="effect"]').selectOption('deny');
  await page.locator('#policy-rule-form [name="pattern"]').fill('network.fetch');
  await page.locator('#policy-rule-form button[type="submit"]').click();
  await page.locator('.rule-line code').getByText('network.fetch', { exact: true }).waitFor();

  // Script runner lists real package scripts, shows exact commands and executes only on approval.
  await page.locator('a[data-route="/scripts"]').click();
  await page.locator('[data-action="run-script"][data-name="test"]').waitFor();
  await page.locator('[data-action="run-script"][data-name="test"]').click();
  await page.waitForURL('**/execution');
  await page.waitForFunction(() => {
    const badges = [...document.querySelectorAll('.run-overview .status-badge')];
    return badges.some((badge) => badge.textContent.trim().toLowerCase() === 'passed');
  }, null, { timeout: 20000 });
  assert.match(await page.locator('.run-overview').innerText(), /Project script: test/);

  // Planner previews declared pre/post hooks and executes them in the traced lifecycle.
  await rm(path.join(project, 'forge-pre-hook.marker'), { force: true });
  await rm(path.join(project, 'forge-post-hook.marker'), { force: true });
  await page.locator('a[data-route="/planner"]').first().click();
  await page.locator('#planner-form [name="profile"]').selectOption('quick');
  await page.locator('#planner-form button[type="submit"]').click();
  await page.locator('input[name="selected-check"]').first().waitFor();
  await page.getByText('Verification lifecycle hooks', { exact: true }).waitFor();
  await page.getByText('hook:preVerification:prepare:verification', { exact: false }).waitFor();
  await page.getByText('hook:postVerification:cleanup:verification', { exact: false }).waitFor();
  const planDownloadPromise = page.waitForEvent('download');
  await page.locator('[data-action="export-plan"]').click();
  const planDownload = await planDownloadPromise;
  assert.equal(planDownload.suggestedFilename(), 'forge-execution-plan.json');
  const runsBeforeFirstPlannerRun = await existingRunIds(page);
  await page.locator('[data-action="run-plan"]').click();
  await page.waitForURL('**/execution');
  const firstPlannerRun = await waitForAdditionalTerminalRun(page, runsBeforeFirstPlannerRun);
  assert.equal(firstPlannerRun.status, 'passed', JSON.stringify(firstPlannerRun));
  assert.equal(firstPlannerRun.approval.actor, 'browser-owner');
  assert.equal(firstPlannerRun.approval.method, 'control-center');
  assert.ok(firstPlannerRun.checks.some((check) => check.name === 'hook:preVerification:prepare:verification'));
  assert.ok(firstPlannerRun.checks.some((check) => check.name === 'hook:postVerification:cleanup:verification'));
  assert.equal(await readFile(path.join(project, 'forge-pre-hook.marker'), 'utf8'), 'ready');
  assert.equal(await readFile(path.join(project, 'forge-post-hook.marker'), 'utf8'), 'done');
  const firstPlannerTraceId = firstPlannerRun.traceId;
  assert.match(firstPlannerTraceId, /^[0-9a-f-]{36}$/i);
  await page.waitForFunction(() => (
    document.querySelector('.run-overview .status-badge')?.textContent?.trim().toLowerCase() === 'passed'
  ), null, { timeout: 20000 });
  assert.equal(
    (await page.locator('.run-overview .status-badge').first().textContent()).trim().toLowerCase(),
    'passed',
    'the actual local verification run must pass'
  );

  // Generate a second genuine engine run so the baseline/candidate comparison
  // is exercised with two persisted traces, not fabricated fixture data.
  await page.locator('a[data-route="/planner"]').first().click();
  await page.locator('#planner-form [name="profile"]').selectOption('quick');
  await page.locator('#planner-form button[type="submit"]').click();
  await page.locator('input[name="selected-check"]').first().waitFor();
  const runsBeforeSecondPlannerRun = await existingRunIds(page);
  await page.locator('[data-action="run-plan"]').click();
  await page.waitForURL('**/execution');
  const secondPlannerRun = await waitForAdditionalTerminalRun(page, runsBeforeSecondPlannerRun);
  assert.equal(secondPlannerRun.status, 'passed', JSON.stringify(secondPlannerRun));
  const secondPlannerTraceId = secondPlannerRun.traceId;
  assert.notEqual(secondPlannerTraceId, firstPlannerTraceId);

  await page.locator('a[data-route="/traces"]').click();
  const completedTraceRow = page.locator(
    '[data-action="open-trace"][data-id="' + secondPlannerTraceId + '"]'
  );
  await completedTraceRow.waitFor();
  await completedTraceRow.click();
  await page.locator('.event-stream').waitFor();
  assert.match(await page.locator('#trace-detail').innerText(), /engine\.run\.completed/);
  for (const format of ['json', 'csv', 'junit']) {
    const downloadPromise = page.waitForEvent('download');
    await page.locator('[data-action="export-trace"][data-format="' + format + '"]').click();
    const download = await downloadPromise;
    const extension = format === 'junit' ? '.xml' : '.' + format;
    assert.ok(download.suggestedFilename().endsWith(extension), 'trace export should use the format-specific filename');
  }
  await page.waitForFunction(() => (
    document.querySelectorAll('#trace-baseline option').length >= 2
  ), null, { timeout: 10000 });
  assert.ok(await page.locator('#trace-baseline option').count() >= 2,
    'the trace explorer must expose two persisted runs for comparison');
  await page.locator('#trace-candidate').selectOption({ index: 0 });
  await page.locator('#trace-baseline').selectOption({ index: 1 });
  await page.locator('#trace-max-runtime-increase').fill('10000');
  await page.locator('[data-action="compare-traces"]').click();
  await page.locator('.comparison-summary').waitFor();
  assert.match(await page.locator('#trace-comparison-result').innerText(), /QUALITY SCORE/);
  assert.match(await page.locator('#trace-comparison-result').innerText(), /REGRESSIONS/i);
  assert.match(await page.locator('#trace-comparison-result').innerText(), /REGRESSION BUDGETS PASSED/);

  // AI is optional and explicitly local. CI does not need an Ollama daemon.
  await page.locator('a[data-route="/assistant"]').click();
  await page.locator('.provider-card').waitFor();
  assert.match(await page.locator('.provider-card').innerText(), /Ollama/);

  // Session logout and password login return to the real owner account.
  await page.locator('#logout').click();
  await page.locator('#login-view').waitFor({ state: 'visible' });
  await page.locator('#login-form [name="username"]').fill('browser-owner');
  await page.locator('#login-form [name="password"]').fill('browser-test-password-strong');
  await page.locator('#login-form button[type="submit"]').click();
  await page.locator('#app-shell').waitFor({ state: 'visible' });
  await page.locator('.page-heading h1').waitFor();
  assert.equal(await page.locator('#sidebar-user').textContent(), 'FORGE BROWSER MAINTAINER');
  await page.waitForURL('**/assistant');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('a[data-route="/activity"]').first().click();
  await page.waitForURL('**/activity');
  await page.locator('.page-heading h1').getByText('Activity', { exact: false }).waitFor();
  assert.deepEqual(failures, []);
  process.stdout.write('Playwright multi-page Control Center E2E passed.\n');
} finally {
  if (browser) await browser.close();
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  await rm(project, { recursive: true, force: true });
}
