import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGui } from '../src/gui.js';

const sourceGuiRoot = path.dirname(fileURLToPath(import.meta.url));
const configuredPort = process.env.PORT === undefined ? 4820 : Number(process.env.PORT);
if (!Number.isInteger(configuredPort) || configuredPort < 0 || configuredPort > 65535) {
  process.stderr.write('FORGE dev server: PORT must be an integer from 0 to 65535.\n');
  process.exitCode = 2;
} else {
  const { server, url } = await startGui({
    projectRoot: process.cwd(),
    port: configuredPort,
    stdout: process.stdout,
    guiRoot: sourceGuiRoot,
  });
  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    process.stdout.write('\nFORGE dev server: stopping after ' + signal + '…\n');
    server.close(() => { process.exitCode = 0; });
    server.closeIdleConnections?.();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.stdout.write('UI workspace: ' + new URL(url).origin + ' · source: ui/\n');
}
