import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiAuth } from '../src/gui-auth.js';
import { main } from '../src/cli.js';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-credential-cli-'));
  const state = path.join(root, 'private-state');
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'credential-cli-fixture', version: '1.0.0' }));
  const auth = createGuiAuth({ stateDirectory: state, workspacePath: root });
  auth.setup({
    username: 'forge-cli-owner',
    displayName: 'FORGE CLI Owner',
    password: 'forge-cli-owner-password',
    confirmPassword: 'forge-cli-owner-password',
    settings: { workspacePath: root },
  });
  return { root, state, auth, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function io() {
  let stdout = '';
  let stderr = '';
  return {
    stdout: { write: (value) => { stdout += value; } },
    stderr: { write: (value) => { stderr += value; } },
    get output() { return stdout; },
    get errors() { return stderr; },
  };
}

test('CLI credential commands add, list, reveal and delete without password or secret arguments', async () => {
  const f = fixture();
  try {
    const answers = [
      'forge-cli-owner-password',
      'private-cli-secret-token',
      'forge-cli-owner-password',
      'forge-cli-owner-password',
      'forge-cli-owner-password',
      'DELETE',
    ];
    const promptSecret = async () => answers.shift();
    const base = { cwd: f.root, vaultAuth: f.auth, promptSecret };
    const addIo = io();
    assert.equal(await main([
      'credentials', 'add', 'GitHub deployment token',
      '--username', 'release-bot', '--notes', 'Local deployment workflow', '--json',
    ], { ...base, ...addIo }), 0);
    const created = JSON.parse(addIo.output).credential;
    assert.equal(created.label, 'GitHub deployment token');
    assert.equal(Object.hasOwn(created, 'secret'), false);

    const listIo = io();
    assert.equal(await main(['credentials', 'list', '--json'], { ...base, ...listIo }), 0);
    const listed = JSON.parse(listIo.output).credentials;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, created.id);
    assert.equal(Object.hasOwn(listed[0], 'secret'), false);

    const revealIo = io();
    assert.equal(await main(['credentials', 'reveal', created.id], { ...base, ...revealIo }), 0);
    assert.match(revealIo.output, /private-cli-secret-token/);

    const deleteIo = io();
    assert.equal(await main(['credentials', 'delete', created.id], { ...base, ...deleteIo }), 0);
    assert.match(deleteIo.output, /Deleted credential/);
    assert.deepEqual(f.auth.openCredentialVault('forge-cli-owner-password').list(), []);

    const ciphertext = readFileSync(path.join(f.state, 'credentials.enc.json'), 'utf8');
    assert.equal(ciphertext.includes('private-cli-secret-token'), false);
  } finally {
    f.cleanup();
  }
});

test('CLI credential commands reject password arguments and non-interactive prompts', async () => {
  const f = fixture();
  try {
    const result = io();
    assert.equal(await main(['credentials', 'list', '--password', 'unsafe'], {
      cwd: f.root,
      vaultAuth: f.auth,
      promptSecret: async () => 'forge-cli-owner-password',
      ...result,
    }), 2);
    assert.match(result.errors, /Unsupported credential option/);

    const nonInteractive = io();
    assert.equal(await main(['credentials', 'list'], {
      cwd: f.root,
      vaultAuth: f.auth,
      stdin: { isTTY: false },
      ...nonInteractive,
    }), 2);
    assert.match(nonInteractive.errors, /interactive terminal/);
  } finally {
    f.cleanup();
  }
});
