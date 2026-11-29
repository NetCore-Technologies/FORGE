import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGuiAuth } from '../src/gui-auth.js';

const PASSWORD = 'forge-auth-test-password-strong';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'forge-auth-test-'));
  return {
    root,
    state: path.join(root, 'private-state'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function setup(auth, workspacePath, overrides = {}) {
  return auth.setup({
    username: 'forge-owner',
    displayName: 'FORGE Owner',
    password: PASSWORD,
    confirmPassword: PASSWORD,
    settings: {
      workspacePath,
      theme: 'morning',
      morningStart: '06:30',
      eveningStart: '19:15',
      sessionTimeoutMinutes: 15,
      ...overrides,
    },
  });
}

test('local owner account stores a scrypt hash outside the project and issues an HttpOnly session', () => {
  const f = fixture();
  try {
    const auth = createGuiAuth({ stateDirectory: f.state, workspacePath: f.root });
    assert.equal(auth.isConfigured(), false);
    const user = setup(auth, f.root);
    assert.equal(user.username, 'forge-owner');
    assert.equal(user.displayName, 'FORGE Owner');
    assert.equal(user.role, 'owner');
    assert.equal(auth.isConfigured(), true);

    const accountFile = path.join(f.state, 'account.json');
    const settingsFile = path.join(f.state, 'settings.json');
    const account = JSON.parse(readFileSync(accountFile, 'utf8'));
    const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.notEqual(account.passwordHash, PASSWORD);
    assert.notEqual(account.passwordSalt, PASSWORD);
    assert.equal(account.passwordHash.length, 88);
    assert.equal(account.passwordSalt.length, 44);
    assert.equal(readFileSync(accountFile, 'utf8').includes(PASSWORD), false);
    assert.equal(settings.workspacePath, f.root);
    assert.equal(settings.theme, 'morning');
    assert.equal(settings.sessionTimeoutMinutes, 15);
    if (process.platform !== 'win32') {
      assert.equal(statSync(f.state).mode & 0o777, 0o700);
      assert.equal(statSync(accountFile).mode & 0o777, 0o600);
      assert.equal(statSync(settingsFile).mode & 0o777, 0o600);
    }

    const login = auth.login({ username: 'FORGE-OWNER', password: PASSWORD });
    assert.match(login.cookie, /^forge_session=[A-Za-z0-9_-]{40,64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=900$/);
    const cookie = login.cookie.split(';', 1)[0];
    const session = auth.getUser(cookie);
    assert.equal(session.username, 'forge-owner');
    assert.equal(session.role, 'owner');
    assert.equal(auth.sessionCount(), 1);
    const updatedProfile = auth.updateProfile({ session, displayName: 'Updated FORGE Owner' });
    assert.equal(updatedProfile.displayName, 'Updated FORGE Owner');
    assert.equal(auth.getUser(cookie).displayName, 'Updated FORGE Owner');
    assert.equal(JSON.parse(readFileSync(accountFile, 'utf8')).displayName, 'Updated FORGE Owner');
    assert.throws(() => auth.updateProfile({ session, displayName: ' ' }), /Display name/);
    assert.equal(auth.logout(cookie), 'forge_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
    assert.equal(auth.getUser(cookie), null);
    assert.equal(auth.sessionCount(), 0);
    assert.throws(() => setup(auth, f.root), /already exists/);
  } finally {
    f.cleanup();
  }
});

test('session idle timeout expires inactive sessions and refreshes activity on authenticated requests', () => {
  const f = fixture();
  const realNow = Date.now;
  let clock = 1_000_000;
  Date.now = () => clock;
  try {
    const auth = createGuiAuth({ stateDirectory: f.state, workspacePath: f.root });
    setup(auth, f.root, { sessionTimeoutMinutes: 5 });
    const login = auth.login({ username: 'forge-owner', password: PASSWORD });
    const cookie = login.cookie.split(';', 1)[0];
    assert.ok(auth.getUser(cookie));

    clock += 4 * 60 * 1000;
    assert.ok(auth.getUser(cookie), 'an authenticated request refreshes the idle clock');

    clock += 5 * 60 * 1000 + 1;
    assert.equal(auth.getUser(cookie), null);
    assert.equal(auth.sessionCount(), 0);
  } finally {
    Date.now = realNow;
    f.cleanup();
  }
});

test('password changes revoke every existing session and only the new password works', () => {
  const f = fixture();
  try {
    const auth = createGuiAuth({ stateDirectory: f.state, workspacePath: f.root });
    setup(auth, f.root);
    const first = auth.login({ username: 'forge-owner', password: PASSWORD });
    const second = auth.login({ username: 'forge-owner', password: PASSWORD });
    const session = auth.getUser(first.cookie.split(';', 1)[0]);
    assert.equal(auth.sessionCount(), 2);

    auth.changePassword({
      session,
      currentPassword: PASSWORD,
      newPassword: 'forge-new-password-even-stronger',
      confirmPassword: 'forge-new-password-even-stronger',
    });
    assert.equal(auth.sessionCount(), 0);
    assert.equal(auth.getUser(first.cookie.split(';', 1)[0]), null);
    assert.equal(auth.getUser(second.cookie.split(';', 1)[0]), null);
    assert.throws(() => auth.login({ username: 'forge-owner', password: PASSWORD }), /incorrect/);
    const login = auth.login({ username: 'forge-owner', password: 'forge-new-password-even-stronger' });
    assert.ok(auth.getUser(login.cookie.split(';', 1)[0]));
  } finally {
    f.cleanup();
  }
});

test('account storage refuses a symbolic-link state directory', { skip: process.platform === 'win32' }, () => {
  const f = fixture();
  try {
    const outside = mkdtempSync(path.join(f.root, 'outside-'));
    const link = path.join(f.root, 'state-link');
    symlinkSync(outside, link);
    assert.throws(() => createGuiAuth({ stateDirectory: link, workspacePath: f.root }),
      /real directory|not a directory|symbolic link/i);
    assert.equal(lstatSync(link).isSymbolicLink(), true);
  } finally {
    f.cleanup();
  }
});
