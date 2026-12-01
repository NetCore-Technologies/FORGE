import { lstatSync, realpathSync } from 'node:fs';

const TOOL_PATHS = Object.freeze({
  git: Object.freeze({
    win32: [
      'C:\\Program Files\\Git\\cmd\\git.exe',
      'C:\\Program Files\\Git\\bin\\git.exe',
      'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
    ],
    default: ['/usr/bin/git', '/bin/git', '/usr/local/bin/git'],
  }),
  bash: Object.freeze({
    win32: ['C:\\Program Files\\Git\\bin\\bash.exe'],
    default: ['/usr/bin/bash', '/bin/bash'],
  }),
  'dpkg-deb': Object.freeze({
    default: ['/usr/bin/dpkg-deb', '/bin/dpkg-deb'],
  }),
});

/**
 * Resolve a host tool only from known system locations. Never consult ambient PATH.
 * The returned path is canonical and its final target is checked as a regular file.
 */
export function resolveTrustedSystemTool(name, platform = process.platform) {
  const candidates = TOOL_PATHS[name]?.[platform] || TOOL_PATHS[name]?.default || [];
  for (const candidate of candidates) {
    try {
      const resolved = realpathSync(candidate);
      const info = lstatSync(resolved);
      if (info.isFile() && !info.isSymbolicLink()) return resolved;
    } catch (cause) {
      if (cause?.code !== 'ENOENT' && cause?.code !== 'ENOTDIR') throw cause;
    }
  }
  throw new Error('A trusted ' + name + ' executable was not found in the supported system locations.');
}
