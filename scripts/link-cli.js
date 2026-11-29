import {
  existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = os.homedir();
const binDirectory = path.join(home, '.local', 'bin');
const target = path.join(root, 'bin', process.platform === 'win32' ? 'forge.js' : 'forge.js');
mkdirSync(binDirectory, { recursive: true, mode: 0o755 });

if (process.platform === 'win32') {
  const launcher = path.join(binDirectory, 'forge.cmd');
  const safeTarget = target.replace(/%/g, '%%').replace(/"/g, '""');
  const content = '@echo off\r\nnode "' + safeTarget + '" %*\r\n';
  writeFileSync(launcher, content, { mode: 0o644 });
  process.stdout.write('Created ' + launcher + '\n');
} else {
  const launcher = path.join(binDirectory, 'forge');
  if (existsSync(launcher)) {
    const info = lstatSync(launcher);
    if (!info.isSymbolicLink()) {
      throw new Error(launcher + ' already exists and is not a symbolic link; it was left untouched.');
    }
    const current = path.resolve(binDirectory, readFileSyncLink(launcher));
    if (current !== target) {
      throw new Error(launcher + ' points to a different target; remove it manually before relinking.');
    }
  } else {
    symlinkSync(target, launcher);
  }
  for (const startupFile of ['.profile', '.bashrc']) {
    const file = path.join(home, startupFile);
    let current = '';
    try { current = readFileSync(file, 'utf8'); } catch (cause) {
      if (cause?.code !== 'ENOENT') throw cause;
    }
    const line = 'export PATH="$HOME/.local/bin:$PATH"';
    if (!current.split(/\r?\n/).includes(line)) {
      writeFileSync(file, (current && !current.endsWith('\n') ? current + '\n' : current) + line + '\n', { mode: 0o600 });
    }
  }
  process.stdout.write('Linked forge → ' + target + '\n');
  process.stdout.write('User command: ' + launcher + '\n');
  process.stdout.write('For this terminal, run: export PATH="$HOME/.local/bin:$PATH"\n');
  process.stdout.write('Then run: forge --help\n');
}

function readFileSyncLink(file) {
  return import.meta.resolve ? fileURLToPath(new URL(path.relative(root, file), import.meta.url)) : file;
}
