import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const SESSION_COOKIE = 'forge_session';
const PASSWORD_BYTES = 64;
const MAX_ACCOUNT_BYTES = 32 * 1024;
const MAX_SETTINGS_BYTES = 32 * 1024;
const DEFAULT_SESSION_MINUTES = 60;

function defaultStateDirectory() {
  if (process.env.FORGE_DATA_DIR) return path.resolve(process.env.FORGE_DATA_DIR);
  const root = process.platform === 'win32'
    ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
    : path.join(os.homedir(), '.config');
  return path.join(root, 'forge', 'control-center');
}

function ensureStateDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('FORGE account storage must be a real directory, not a symbolic link.');
  }
}

function readJson(file, maxBytes) {
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > maxBytes) {
      throw new Error('FORGE account storage file is not a regular file or exceeds its size limit.');
    }
    return JSON.parse(readFileSync(descriptor, 'utf8'));
  } catch (cause) {
    if (cause?.code === 'ENOENT') return null;
    throw cause;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function atomicJson(file, value) {
  const directory = path.dirname(file);
  ensureStateDirectory(directory);
  try {
    const info = lstatSync(file);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error('FORGE account storage target must be a regular file.');
    }
  } catch (cause) {
    if (cause?.code !== 'ENOENT') throw cause;
  }
  const temporary = file + '.' + process.pid + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
  } catch (cause) {
    try { unlinkSync(temporary); } catch { /* Preserve the original filesystem error. */ }
    throw cause;
  }
}

function validateUsername(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(value)) {
    throw new Error('Username must be 3–32 characters and use letters, numbers, dots, dashes or underscores.');
  }
  return value.toLowerCase();
}

function validatePassword(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 256 || value.trim().length < 12) {
    throw new Error('Password must contain at least 12 non-whitespace characters and no more than 256 characters.');
  }
  return value;
}

function validateDisplayName(value, fallback) {
  const candidate = value === undefined || value === null || value === '' ? fallback : value;
  if (typeof candidate !== 'string' || candidate.trim().length < 1 || candidate.trim().length > 80) {
    throw new Error('Display name must be between 1 and 80 characters.');
  }
  return candidate.trim();
}

function parseTime(value, fallback) {
  const selected = value === undefined ? fallback : value;
  if (typeof selected !== 'string' || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(selected)) {
    throw new Error('Theme change times must use 24-hour HH:MM format.');
  }
  return selected;
}

function validateTimeout(value, fallback = DEFAULT_SESSION_MINUTES) {
  const selected = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(selected) || selected < 5 || selected > 720) {
    throw new Error('Session timeout must be between 5 and 720 minutes.');
  }
  return selected;
}

function validateTheme(value, fallback = 'auto') {
  const selected = value === undefined ? fallback : value;
  if (!['auto', 'morning', 'evening'].includes(selected)) {
    throw new Error('Theme must be auto, morning or evening.');
  }
  return selected;
}

function tokenDigest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

function safeAccount(account) {
  return {
    id: account.id,
    username: account.username,
    displayName: account.displayName,
    createdAt: account.createdAt,
    role: 'owner',
  };
}

export function createGuiAuth({ stateDirectory = defaultStateDirectory(), workspacePath = process.cwd() } = {}) {
  const directory = path.resolve(stateDirectory);
  ensureStateDirectory(directory);
  const accountFile = path.join(directory, 'account.json');
  const settingsFile = path.join(directory, 'settings.json');
  const sessions = new Map();
  const failedLogins = new Map();

  const defaultSettings = () => ({
    schemaVersion: 1,
    theme: 'auto',
    morningStart: '07:00',
    eveningStart: '18:00',
    sessionTimeoutMinutes: DEFAULT_SESSION_MINUTES,
    workspacePath: path.resolve(workspacePath),
    updatedAt: new Date().toISOString(),
  });

  const readAccount = () => {
    const account = readJson(accountFile, MAX_ACCOUNT_BYTES);
    if (!account) return null;
    if (account.schemaVersion !== 1 || typeof account.username !== 'string'
      || typeof account.passwordSalt !== 'string' || typeof account.passwordHash !== 'string') {
      throw new Error('FORGE account file has an unsupported or corrupt schema.');
    }
    return account;
  };

  const readSettings = () => {
    const stored = readJson(settingsFile, MAX_SETTINGS_BYTES);
    if (!stored) return defaultSettings();
    return {
      schemaVersion: 1,
      theme: validateTheme(stored.theme),
      morningStart: parseTime(stored.morningStart, '07:00'),
      eveningStart: parseTime(stored.eveningStart, '18:00'),
      sessionTimeoutMinutes: validateTimeout(stored.sessionTimeoutMinutes),
      workspacePath: typeof stored.workspacePath === 'string' ? path.resolve(stored.workspacePath) : path.resolve(workspacePath),
      updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : new Date().toISOString(),
    };
  };

  const writeSettings = (settings) => {
    const next = {
      schemaVersion: 1,
      theme: validateTheme(settings.theme),
      morningStart: parseTime(settings.morningStart, '07:00'),
      eveningStart: parseTime(settings.eveningStart, '18:00'),
      sessionTimeoutMinutes: validateTimeout(settings.sessionTimeoutMinutes),
      workspacePath: path.resolve(settings.workspacePath),
      updatedAt: new Date().toISOString(),
    };
    atomicJson(settingsFile, next);
    return next;
  };

  const configured = () => Boolean(readAccount());

  const setup = ({ username, displayName, password, confirmPassword, settings = {} }) => {
    if (readAccount()) throw new Error('A FORGE owner account already exists. Sign in instead.');
    const normalizedUsername = validateUsername(username);
    const checkedPassword = validatePassword(password);
    if (confirmPassword !== undefined && confirmPassword !== checkedPassword) {
      throw new Error('Password confirmation does not match.');
    }
    const salt = randomBytes(32);
    const hash = scryptSync(checkedPassword, salt, PASSWORD_BYTES, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const account = {
      schemaVersion: 1,
      id: randomUUID(),
      username: normalizedUsername,
      displayName: validateDisplayName(displayName, normalizedUsername),
      passwordSalt: salt.toString('base64'),
      passwordHash: hash.toString('base64'),
      createdAt: new Date().toISOString(),
    };
    const initial = defaultSettings();
    const nextSettings = {
      ...initial,
      theme: validateTheme(settings.theme),
      morningStart: parseTime(settings.morningStart, initial.morningStart),
      eveningStart: parseTime(settings.eveningStart, initial.eveningStart),
      sessionTimeoutMinutes: validateTimeout(settings.sessionTimeoutMinutes, initial.sessionTimeoutMinutes),
      workspacePath: path.resolve(settings.workspacePath || workspacePath),
    };
    atomicJson(accountFile, account);
    try {
      writeSettings(nextSettings);
    } catch (cause) {
      try { unlinkSync(accountFile); } catch { /* Report the original setup error. */ }
      throw cause;
    }
    return safeAccount(account);
  };

  const authenticatePassword = (username, password) => {
    const account = readAccount();
    if (!account) throw new Error('First-time setup is required.');
    const normalizedUsername = typeof username === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(username)
      ? username.toLowerCase() : '';
    if (!normalizedUsername || normalizedUsername !== account.username
      || typeof password !== 'string' || password.length > 256) {
      // Keep the timing path close to the valid-user path.
      scryptSync(String(password || '').slice(0, 256), Buffer.alloc(32), PASSWORD_BYTES,
        { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
      return null;
    }
    const salt = Buffer.from(account.passwordSalt, 'base64');
    const expected = Buffer.from(account.passwordHash, 'base64');
    const actual = scryptSync(password, salt, PASSWORD_BYTES,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return expected.length === actual.length && timingSafeEqual(expected, actual) ? account : null;
  };

  const issueSession = (account) => {
    const token = randomBytes(32).toString('base64url');
    const settings = readSettings();
    const now = Date.now();
    const session = {
      accountId: account.id,
      username: account.username,
      displayName: account.displayName,
      createdAt: now,
      lastSeenAt: now,
      absoluteExpiry: now + 24 * 60 * 60 * 1000,
    };
    sessions.set(tokenDigest(token), session);
    return {
      token,
      cookie: SESSION_COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age='
        + (settings.sessionTimeoutMinutes * 60),
      user: safeAccount(account),
    };
  };

  const sessionForCookie = (header) => {
    const token = readCookie(header, SESSION_COOKIE);
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
    const digest = tokenDigest(token);
    const session = sessions.get(digest);
    if (!session) return null;
    const settings = readSettings();
    const now = Date.now();
    const idleLimit = settings.sessionTimeoutMinutes * 60 * 1000;
    if (now - session.lastSeenAt > idleLimit || now > session.absoluteExpiry) {
      sessions.delete(digest);
      return null;
    }
    session.lastSeenAt = now;
    return {
      id: session.accountId,
      username: session.username,
      displayName: session.displayName,
      role: 'owner',
      sessionStartedAt: new Date(session.createdAt).toISOString(),
      sessionExpiresAt: new Date(Math.min(session.absoluteExpiry, now + idleLimit)).toISOString(),
    };
  };

  const logout = (header) => {
    const token = readCookie(header, SESSION_COOKIE);
    if (token) sessions.delete(tokenDigest(token));
    return SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0';
  };

  const login = ({ username, password, remoteAddress = 'local' }) => {
    const key = String(remoteAddress).slice(0, 64);
    const state = failedLogins.get(key) || { count: 0, blockedUntil: 0 };
    const now = Date.now();
    if (now < state.blockedUntil) throw new Error('Too many sign-in attempts. Wait 60 seconds and try again.');
    const account = authenticatePassword(username, password);
    if (!account) {
      state.count += 1;
      if (state.count >= 8) {
        state.count = 0;
        state.blockedUntil = now + 60_000;
      }
      failedLogins.set(key, state);
      throw new Error('Username or password is incorrect.');
    }
    failedLogins.delete(key);
    return issueSession(account);
  };

  const updateProfile = ({ session, displayName }) => {
    if (!session) throw new Error('Sign in is required.');
    const account = readAccount();
    if (!account || account.id !== session.id) throw new Error('The local owner account could not be found.');
    const next = {
      ...account,
      displayName: validateDisplayName(displayName, account.username),
      profileUpdatedAt: new Date().toISOString(),
    };
    atomicJson(accountFile, next);
    for (const active of sessions.values()) {
      if (active.accountId === account.id) active.displayName = next.displayName;
    }
    return safeAccount(next);
  };

  const changePassword = ({ session, currentPassword, newPassword, confirmPassword }) => {
    if (!session) throw new Error('Sign in is required.');
    const account = authenticatePassword(session.username, currentPassword);
    if (!account) throw new Error('Current password is incorrect.');
    const checkedPassword = validatePassword(newPassword);
    if (confirmPassword !== checkedPassword) throw new Error('New password confirmation does not match.');
    const salt = randomBytes(32);
    const hash = scryptSync(checkedPassword, salt, PASSWORD_BYTES,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    atomicJson(accountFile, {
      ...account,
      passwordSalt: salt.toString('base64'),
      passwordHash: hash.toString('base64'),
      passwordChangedAt: new Date().toISOString(),
    });
    sessions.clear();
    return safeAccount({ ...account, passwordSalt: '', passwordHash: '' });
  };

  const refreshCookie = (header) => {
    const token = readCookie(header, SESSION_COOKIE);
    if (!token || !sessionForCookie(header)) return null;
    const settings = readSettings();
    return SESSION_COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age='
      + (settings.sessionTimeoutMinutes * 60);
  };

  return {
    isConfigured: configured,
    setup,
    login,
    updateProfile,
    changePassword,
    getUser: sessionForCookie,
    issueSession,
    refreshCookie,
    logout,
    getSettings: readSettings,
    updateSettings: writeSettings,
    sessionCount: () => sessions.size,
  };
}
