import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createGuiServer } from '../src/gui.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-operations-'));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({
    name: 'forge-operations-fixture',
    version: '1.0.0',
    scripts: {
      test: 'node -e "process.exit(0)"',
      lint: 'node -e "process.exit(0)"',
    },
  }));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

async function withServer(projectRoot, callback) {
  const stateDirectory = path.join(projectRoot, '.forge-auth-test');
  const server = createGuiServer(projectRoot, { stateDirectory });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const origin = 'http://127.0.0.1:' + address.port;
  try {
    const unauthenticated = await fetch(origin + '/api/auth/setup', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'forge-operations',
        displayName: 'FORGE Operations',
        password: 'forge-operations-password-strong',
        confirmPassword: 'forge-operations-password-strong',
        settings: {
          workspacePath: projectRoot,
          theme: 'evening',
          morningStart: '07:30',
          eveningStart: '18:30',
          sessionTimeoutMinutes: 60,
        },
      }),
    });
    assert.equal(unauthenticated.status, 201);
    const cookie = String(unauthenticated.headers.get('set-cookie') || '').split(';', 1)[0];
    const request = (url, options = {}) => fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Cookie: cookie },
    });
    await callback({ origin, request, cookie });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function waitForRun(request, origin, id, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await request(origin + '/api/verification-runs/' + encodeURIComponent(id));
    assert.equal(response.status, 200);
    const { run } = await response.json();
    if (['passed', 'failed', 'cancelled', 'error'].includes(run.status)) return run;
    await delay(50);
  }
  throw new Error('Project script did not finish before the test deadline.');
}

test('Control Center exposes a project script catalogue and executes only confirmed manifest scripts', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const anonymous = await fetch(origin + '/api/tasks');
      assert.equal(anonymous.status, 401);

      const tasksResponse = await request(origin + '/api/tasks');
      assert.equal(tasksResponse.status, 200);
      const taskCatalogue = await tasksResponse.json();
      assert.ok(Array.isArray(taskCatalogue.tasks));
      assert.ok(taskCatalogue.tasks.some((task) => task.name === 'test'));
      const tasks = await tasksResponse.json();
      assert.equal(tasks.packageManager, 'npm');
      assert.deepEqual(tasks.scripts.map((script) => script.name).sort(), ['lint', 'test']);
      assert.ok(tasks.scripts.every((script) => script.requiresConfirmation));

      const unconfirmed = await request(origin + '/api/tasks/run', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'test' }),
      });
      assert.equal(unconfirmed.status, 400);

      const unknown = await request(origin + '/api/tasks/run', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'deploy-production', confirmed: true }),
      });
      assert.equal(unknown.status, 404);

      const started = await request(origin + '/api/tasks/run', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'test', confirmed: true, timeoutSeconds: 30, retries: 0 }),
      });
      assert.equal(started.status, 202);
      const { run: accepted } = await started.json();
      assert.equal(accepted.kind, 'script');
      assert.equal(accepted.scriptName, 'test');
      const completed = await waitForRun(request, origin, accepted.id);
      assert.equal(completed.status, 'passed');
      assert.equal(completed.kind, 'script');
      assert.equal(completed.scriptName, 'test');
      assert.equal(completed.checks[0].status, 'passed');
      assert.equal(completed.evidenceSaved, true);

      const traces = await (await request(origin + '/api/traces?limit=5')).json();
      assert.ok(traces.traces.some((trace) => trace.traceId === accepted.traceId));
      const events = readFileSync(path.join(f.root, '.forge', 'events.jsonl'), 'utf8')
        .trim().split(/\r?\n/).map((line) => JSON.parse(line));
      assert.ok(events.some((event) => event.correlationId === accepted.traceId && event.status === 'passed'));
    });
  } finally {
    f.cleanup();
  }
});

test('Guardrail mutations persist and explicit deny takes precedence over allow', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      for (const effect of ['allow', 'deny']) {
        const response = await request(origin + '/api/policy/rules', {
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ effect, operation: 'add', pattern: 'network.fetch' }),
        });
        assert.equal(response.status, 200);
      }

      const evaluated = await request(origin + '/api/policy/evaluate?tool=network.fetch');
      assert.equal(evaluated.status, 200);
      const result = await evaluated.json();
      assert.equal(result.decision, 'deny');
      assert.equal(result.reason, 'explicit-deny');
      assert.equal(result.matchedRule, 'network.fetch');

      const file = JSON.parse(readFileSync(path.join(f.root, '.forge', 'policy.json'), 'utf8'));
      assert.ok(file.allow.includes('network.fetch'));
      assert.ok(file.deny.includes('network.fetch'));

      const invalid = await request(origin + '/api/policy/rules', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ effect: 'allow', operation: 'add', pattern: '../../etc/passwd' }),
      });
      assert.equal(invalid.status, 400);
    });
  } finally {
    f.cleanup();
  }
});

test('workspace, theme and idle timeout preferences validate and persist', async () => {
  const f = fixture();
  const second = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-workspace-'));
  writeFileSync(path.join(second, 'package.json'), JSON.stringify({
    name: 'forge-second-workspace',
    version: '2.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
  }));
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const saved = await request(origin + '/api/settings', {
        method: 'PUT',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspacePath: second,
          theme: 'morning',
          morningStart: '06:00',
          eveningStart: '20:00',
          sessionTimeoutMinutes: 30,
        }),
      });
      assert.equal(saved.status, 200);
      const settings = (await saved.json()).settings;
      assert.equal(settings.workspacePath, second);
      assert.equal(settings.theme, 'morning');
      assert.equal(settings.morningStart, '06:00');
      assert.equal(settings.eveningStart, '20:00');
      assert.equal(settings.sessionTimeoutMinutes, 30);

      const overview = await request(origin + '/api/overview');
      assert.equal((await overview.json()).project.name, 'forge-second-workspace');

      const invalidTimeout = await request(origin + '/api/settings', {
        method: 'PUT',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionTimeoutMinutes: 1 }),
      });
      assert.equal(invalidTimeout.status, 400);
    });
  } finally {
    f.cleanup();
    rmSync(second, { recursive: true, force: true });
  }
});

test('AI status only describes the local Ollama endpoint', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const response = await request(origin + '/api/ai/status');
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.provider, 'ollama');
      assert.equal(result.endpoint, 'http://127.0.0.1:11434');
      assert.ok(['online', 'offline'].includes(result.status));
      assert.ok(Array.isArray(result.models));
    });
  } finally {
    f.cleanup();
  }
});

test('saved workspace survives a server restart while old browser sessions are revoked', async () => {
  const f = fixture();
  const second = mkdtempSync(path.join(os.tmpdir(), 'forge-gui-restored-workspace-'));
  writeFileSync(path.join(second, 'package.json'), JSON.stringify({
    name: 'forge-restored-workspace',
    version: '3.0.0',
    scripts: { test: 'node -e "process.exit(0)"' },
  }));
  const stateDirectory = path.join(f.root, '.persisted-control-center');
  let server;
  async function start(root) {
    server = createGuiServer(root, { stateDirectory });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    return 'http://127.0.0.1:' + address.port;
  }
  async function stop() {
    if (!server) return;
    const active = server;
    server = null;
    await new Promise((resolve) => active.close(resolve));
  }
  try {
    const firstOrigin = await start(f.root);
    const setup = await fetch(firstOrigin + '/api/auth/setup', {
      method: 'POST',
      headers: { Origin: firstOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'forge-persist',
        displayName: 'FORGE Persistence',
        password: 'forge-persistence-password-strong',
        confirmPassword: 'forge-persistence-password-strong',
        settings: { workspacePath: second, theme: 'evening', sessionTimeoutMinutes: 60 },
      }),
    });
    assert.equal(setup.status, 201);
    const oldCookie = String(setup.headers.get('set-cookie') || '').split(';', 1)[0];
    await stop();

    const secondOrigin = await start(f.root);
    const oldSession = await fetch(secondOrigin + '/api/overview', {
      headers: { Cookie: oldCookie },
    });
    assert.equal(oldSession.status, 401, 'sessions are memory-only and must not survive the server process');

    const login = await fetch(secondOrigin + '/api/auth/login', {
      method: 'POST',
      headers: { Origin: secondOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'forge-persist',
        password: 'forge-persistence-password-strong',
      }),
    });
    assert.equal(login.status, 200);
    const cookie = String(login.headers.get('set-cookie') || '').split(';', 1)[0];
    const overview = await fetch(secondOrigin + '/api/overview', { headers: { Cookie: cookie } });
    assert.equal(overview.status, 200);
    assert.equal((await overview.json()).project.name, 'forge-restored-workspace');
  } finally {
    await stop();
    f.cleanup();
    rmSync(second, { recursive: true, force: true });
  }
});
test('authenticated owner profile updates persist and refresh the active browser session', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const updated = await request(origin + '/api/auth/profile', {
        method: 'PUT',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: 'New Local Owner Name' }),
      });
      assert.equal(updated.status, 200);
      assert.equal((await updated.json()).user.displayName, 'New Local Owner Name');

      const me = await request(origin + '/api/auth/me');
      assert.equal(me.status, 200);
      assert.equal((await me.json()).user.displayName, 'New Local Owner Name');

      const unsupported = await request(origin + '/api/auth/profile', {
        method: 'PUT',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'someone-else' }),
      });
      assert.equal(unsupported.status, 400);
    });
  } finally {
    f.cleanup();
  }
});
test('credential HTTP endpoints require authentication and re-authenticate every vault operation', async () => {
  const f = fixture();
  try {
    await withServer(f.root, async ({ origin, request }) => {
      const anonymous = await fetch(origin + '/api/credentials/list', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'forge-operations-password-strong' }),
      });
      assert.equal(anonymous.status, 401);

      const wrongPassword = await request(origin + '/api/credentials/list', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'not-the-owner-password' }),
      });
      assert.equal(wrongPassword.status, 400);
      assert.match((await wrongPassword.json()).error, /Owner password is incorrect/);

      const created = await request(origin + '/api/credentials', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'forge-operations-password-strong',
          label: 'Deployment signing token',
          username: 'release-bot',
          secret: 'private-integration-secret-value',
          notes: 'Used by local release automation',
        }),
      });
      assert.equal(created.status, 201);
      const item = (await created.json()).credential;
      assert.equal(item.label, 'Deployment signing token');
      assert.equal(Object.hasOwn(item, 'secret'), false);

      const file = readFileSync(path.join(f.root, '.forge-auth-test', 'credentials.enc.json'), 'utf8');
      assert.match(file, /aes-256-gcm/);
      assert.equal(file.includes('private-integration-secret-value'), false);
      assert.equal(file.includes('Used by local release automation'), false);

      const list = await request(origin + '/api/credentials/list', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'forge-operations-password-strong' }),
      });
      assert.equal(list.status, 200);
      assert.equal((await list.json()).credentials.length, 1);

      const reveal = await request(origin + '/api/credentials/reveal', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'forge-operations-password-strong',
          id: item.id,
        }),
      });
      assert.equal(reveal.status, 200);
      assert.equal((await reveal.json()).credential.secret, 'private-integration-secret-value');

      const deleted = await request(origin + '/api/credentials/delete', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'forge-operations-password-strong',
          id: item.id,
        }),
      });
      assert.deepEqual(await deleted.json(), { deleted: true, id: item.id });
    });
  } finally {
    f.cleanup();
  }
});

