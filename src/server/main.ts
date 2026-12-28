import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createEngine } from '../engine/index.ts';
import { startServer } from './server.ts';

const dataFolder = resolve(process.env.OUTPOST_HOME || join(homedir(), '.outpost'));
const port = Number(process.env.OUTPOST_PORT || 4317);

try {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('OUTPOST_PORT must be a port number.');
  const dev = process.argv.includes('--dev') ? (await import('./dev.ts')).liveReload : undefined;
  const server = await startServer({
    port, dataFolder, createEngine: (library) => createEngine({ workspace: join(dataFolder, 'workspace'), library }), ...(dev ? { dev } : {}),
  });
  console.log(`Outpost is running at ${server.url}\nPress Ctrl+C to stop.`);
  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (closing) return;
      closing = true;
      setTimeout(() => process.exit(1), 8_000).unref();
      server.close().then(() => process.exit(0), () => process.exit(1));
    });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
