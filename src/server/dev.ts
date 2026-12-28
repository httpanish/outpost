import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'vite';

export async function liveReload(server: Server) {
  const vite = await createServer({ server: { middlewareMode: true, hmr: { server } } });
  return {
    handle: (request: IncomingMessage, response: ServerResponse) => vite.middlewares(request, response),
    close: () => vite.close(),
  };
}
