import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { request as httpRequest } from 'node:http';
import { main } from '../src/cli.js';
import { createGuiServer, getGuiOverview } from '../src/gui.js';

function fixture() {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'forge-test-'));
  const out = { value: '' };
  const err = { value: '' };
  const io = {
    stdout: { write: (chunk) => { out.value += String(chunk); } },
    stderr: { write: (chunk) => { err.value += String(chunk); } },
  };
  return { cwd, out, err, io, cleanup: () => rmSync(cwd, { recursive: true, force: true }) };
}

test('help and version are available without a project', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['--help'], { cwd: f.cwd, ...f.io }), 0);
    assert.match(f.out.value, /FORGE .*local-first developer workbench/);
    f.out.value = '';
    assert.equal(await main(['--version'], { cwd: f.cwd, ...f.io }), 0);
    assert.match(f.out.value, /^0\.1\.0\n$/);
  } finally { f.cleanup(); }
});

test('init creates a private, default-deny workspace and refuses accidental replacement', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['init'], { cwd: f.cwd, ...f.io }), 0);
    const policy = JSON.parse(readFileSync(path.join(f.cwd, '.forge/policy.json'), 'utf8'));
    assert.deepEqual(policy, { version: 1, default: 'deny', allow: [], deny: [] });
    assert.equal(await main(['init'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /already initialised/);
  } finally { f.cleanup(); }
});

test('guard is default-deny, supports explicit allow, and explicit deny wins', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    assert.equal(await main(['guard', 'check', '--tool', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 1);
    assert.equal(await main(['guard', 'allow', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(await main(['guard', 'check', '--tool', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(await main(['guard', 'deny', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 0);
    assert.equal(await main(['guard', 'check', '--tool', 'filesystem.read'], { cwd: f.cwd, ...f.io }), 1);
  } finally { f.cleanup(); }
});

test('hook verifier validates raw payload bytes with HMAC-SHA256', async () => {
  const f = fixture();
  try {
    const payload = Buffer.from('{"action":"opened"}', 'utf8');
    writeFileSync(path.join(f.cwd, 'event.json'), payload);
    const secret = 'a-test-secret-that-is-long-enough';
    const signature = createHmac('sha256', secret).update(payload).digest('hex');
    const env = { FORGE_TEST_SECRET: secret };
    assert.equal(await main(['hooks', 'verify', 'event.json', '--secret-env', 'FORGE_TEST_SECRET', '--signature', `sha256=${signature}`], { cwd: f.cwd, env, ...f.io }), 0);
    assert.equal(await main(['hooks', 'verify', 'event.json', '--secret-env', 'FORGE_TEST_SECRET', '--signature', '0'.repeat(64)], { cwd: f.cwd, env, ...f.io }), 1);
  } finally { f.cleanup(); }
});

test('verify runs only supported scripts and records a trace without storing output', async () => {
  const f = fixture();
  try {
    await main(['init'], { cwd: f.cwd, ...f.io });
    f.out.value = '';
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({ name: 'fixture', private: true, scripts: { test: 'node -e "process.exit(0)"' } }));
    assert.equal(await main(['verify', '.', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.status, 'passed');
    assert.deepEqual(report.checks.map((check) => check.name), ['test']);
    const eventLines = readFileSync(path.join(f.cwd, '.forge/events.jsonl'), 'utf8').trim().split('\n');
    assert.equal(JSON.parse(eventLines.at(-1)).type, 'verification');
    assert.equal(eventLines.at(-1).includes('process.exit'), false);
  } finally { f.cleanup(); }
});

test('inspect returns an actionable repository-readiness report without executing project scripts', async () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'sample-project',
      version: '1.0.0',
      description: 'A fixture for the repository inspector',
      license: 'MIT',
      bin: { sample: './bin/sample.js' },
      scripts: { test: 'node -e "process.exit(1)"' },
    }));
    writeFileSync(path.join(f.cwd, 'README.md'), '# Sample project\\n');
    assert.equal(await main(['inspect', '--json'], { cwd: f.cwd, ...f.io }), 0);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.command, 'inspect');
    assert.equal(report.summary.fail, 0);
    assert.ok(report.summary.warn > 0);
    assert.ok(report.checks.some((check) => check.name === 'Security policy' && check.status === 'warn'));
  } finally { f.cleanup(); }
});

test('doctor rejects Node.js versions below the supported minimum', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['doctor', '--json'], { cwd: f.cwd, nodeVersion: '20.11.0', ...f.io }), 1);
    const report = JSON.parse(f.out.value.trim());
    assert.equal(report.ok, false);
    assert.match(report.checks[0].detail, /requires >=22[.]14[.]0/);
  } finally { f.cleanup(); }
});

test('trace limit is validated', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['trace', 'list', '--limit', '0'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /between 1 and 500/);
  } finally { f.cleanup(); }
});

test('GUI overview reports repository state without writing project files', () => {
  const f = fixture();
  try {
    writeFileSync(path.join(f.cwd, 'package.json'), JSON.stringify({
      name: 'gui-fixture', version: '0.2.0', scripts: { test: 'node --test' },
    }));
    const overview = getGuiOverview(f.cwd);
    assert.equal(overview.project.name, 'gui-fixture');
    assert.equal(overview.project.version, '0.2.0');
    assert.equal(overview.policy.default, 'deny');
    assert.equal(overview.capabilities.scriptCount, 1);
    assert.equal(overview.activity.length, 0);
    assert.equal(overview.readiness.pass + overview.readiness.warn, overview.readiness.total);
  } finally { f.cleanup(); }
});

test('GUI is loopback-only and exposes only read-only routes', async () => {
  const f = fixture();
  const server = createGuiServer(f.cwd);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    const baseUrl = 'http://127.0.0.1:' + port;
    const page = await fetch(baseUrl);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /FORGE Control Center/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    const response = await fetch(baseUrl + '/api/overview');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).project.name, path.basename(f.cwd));
    const mutation = await fetch(baseUrl + '/api/overview', { method: 'POST' });
    assert.equal(mutation.status, 405);
    const badHost = await new Promise((resolve, reject) => {
      const request = httpRequest({
        hostname: '127.0.0.1',
        port,
        path: '/api/overview',
        headers: { host: 'attacker.example:' + port },
      }, (response) => {
        response.resume();
        response.once('end', () => resolve(response.statusCode));
      });
      request.once('error', reject);
      request.end();
    });
    assert.equal(badHost, 421);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    f.cleanup();
  }
});

test('GUI command validates its port before starting a server', async () => {
  const f = fixture();
  try {
    assert.equal(await main(['gui', '--port', 'not-a-port'], { cwd: f.cwd, ...f.io }), 2);
    assert.match(f.err.value, /--port must be an integer/);
  } finally { f.cleanup(); }
});
