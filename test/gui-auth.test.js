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
      afternoonStart: '13:00',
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
    assert.equal(settings.afternoonStart, '13:00');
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

test('three-phase themes persist and older settings receive a backward-compatible afternoon default', () => {
  const f = fixture();
  try {
    const auth = createGuiAuth({ stateDirectory: f.state, workspacePath: f.root });
    setup(auth, f.root, { theme: 'afternoon', afternoonStart: '14:00' });
    const settingsFile = path.join(f.state, 'settings.json');
    const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.equal(settings.theme, 'afternoon');
    assert.equal(settings.afternoonStart, '14:00');

    delete settings.afternoonStart;
    writeFileSync(settingsFile, JSON.stringify(settings));
    assert.equal(auth.getSettings().afternoonStart, '13:00');

    const updated = auth.updateSettings({ ...auth.getSettings(), theme: 'evening', afternoonStart: '12:45' });
    assert.equal(updated.theme, 'evening');
    assert.equal(updated.afternoonStart, '12:45');
    assert.throws(() => auth.updateSettings({ ...updated, afternoonStart: updated.morningStart }), /must be different/);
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

test('credential vault encrypts secrets at rest and requires owner password to list or reveal', () => {
  const f = fixture();
  try {
    const auth = createGuiAuth({ stateDirectory: f.state, workspacePath: f.root });
    setup(auth, f.root);
    const login = auth.login({ username: 'forge-owner', password: PASSWORD });
    const session = auth.getUser(login.cookie.split(';', 1)[0]);
    const created = auth.saveCredential({
      session,
      currentPassword: PASSWORD,
      label: 'GitHub access token',
      username: 'forge-owner',
      secret: 'ghp_super_secret_value_for_tests',
      notes: 'Local automation account',
    });
    assert.equal(created.label, 'GitHub access token');
    assert.equal(created.secretLength, 'ghp_super_secret_value_for_tests'.length);
    assert.equal(Object.hasOwn(created, 'secret'), false);

    const vaultPath = path.join(f.state, 'credentials.enc.json');
    const encrypted = readFileSync(vaultPath, 'utf8');
    assert.ok(encrypted.includes('aes-256-gcm'));
    assert.equal(encrypted.includes('ghp_super_secret_value_for_tests'), false);
    assert.equal(encrypted.includes('Local automation account'), false);

    assert.throws(() => auth.listCredentials({ session, currentPassword: 'wrong-password-value' }), /Owner password is incorrect/);
    const listed = auth.listCredentials({ session, currentPassword: PASSWORD });
    assert.equal(listed.length, 1);
    assert.equal(Object.hasOwn(listed[0], 'secret'), false);

    const revealed = auth.revealCredential({
      session,
      currentPassword: PASSWORD,
      id: created.id,
    });
    assert.equal(revealed.secret, 'ghp_super_secret_value_for_tests');
    assert.equal(revealed.username, 'forge-owner');

    const updated = auth.saveCredential({
      session,
      currentPassword: PASSWORD,
      id: created.id,
      label: 'GitHub production token',
      username: 'automation',
      secret: 'updated_secret_value',
      notes: 'Rotated',
    });
    assert.equal(updated.id, created.id);
    assert.equal(auth.revealCredential({
      session,
      currentPassword: PASSWORD,
      id: created.id,
    }).secret, 'updated_secret_value');

    assert.throws(() => auth.deleteCredential({
      session,
      currentPassword: 'incorrect-owner-password',
      id: created.id,
    }), /Owner password is incorrect/);
    assert.deepEqual(auth.deleteCredential({
      session,
      currentPassword: PASSWORD,
      id: created.id,
    }), { deleted: true, id: created.id });
    assert.deepEqual(auth.listCredentials({ session, currentPassword: PASSWORD }), []);
  } finally {
    f.cleanup();
  }
});

test('credential vault is re-encrypted when the owner password changes', () => {
  const f = fixture();
  try {
    const auth = createGuiAuth({ stateDirectory: f.state, workspacePath: f.root });
    setup(auth, f.root);
    const login = auth.login({ username: 'forge-owner', password: PASSWORD });
    const session = auth.getUser(login.cookie.split(';', 1)[0]);
    const item = auth.saveCredential({
      session,
      currentPassword: PASSWORD,
      label: 'Signing key passphrase',
      secret: 'never-write-this-in-plaintext',
    });
    const before = JSON.parse(readFileSync(path.join(f.state, 'credentials.enc.json'), 'utf8'));

    auth.changePassword({
      session,
      currentPassword: PASSWORD,
      newPassword: 'forge-rotated-owner-password',
      confirmPassword: 'forge-rotated-owner-password',
    });
    assert.equal(auth.sessionCount(), 0);
    const after = JSON.parse(readFileSync(path.join(f.state, 'credentials.enc.json'), 'utf8'));
    assert.notEqual(after.salt, before.salt);
    assert.notEqual(after.ciphertext, before.ciphertext);

    assert.throws(() => auth.login({ username: 'forge-owner', password: PASSWORD }), /incorrect/);
    const nextLogin = auth.login({ username: 'forge-owner', password: 'forge-rotated-owner-password' });
    const nextSession = auth.getUser(nextLogin.cookie.split(';', 1)[0]);
    assert.equal(auth.revealCredential({
      session: nextSession,
      currentPassword: 'forge-rotated-owner-password',
      id: item.id,
    }).secret, 'never-write-this-in-plaintext');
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
