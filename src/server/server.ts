import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import type { Engine, Library } from '../engine/index.ts';
import { createApp } from './app.ts';
import { Arxiv } from './arxiv.ts';
import { Chats } from './chats.ts';
import { Database } from './db.ts';
import { EventHub } from './events.ts';
import { OpenAlex } from './openalex.ts';
import { PaperFiles } from './paper-files.ts';
import { Reader } from './reader.ts';
import { CONTENT_POLICY, refusal, SECURITY_HEADERS } from './security.ts';
import { SCOUT } from './scout.ts';
import { StaticFiles } from './static.ts';
import type { ServerEvent } from '../shared/types.ts';

const PROJECT = resolve(import.meta.dirname, '../..');

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

export async function startServer({ port, dataFolder, createEngine, arxiv = new Arxiv(), openAlex = new OpenAlex(), log = console.error, dev }: {
  /** 0 picks a free port. */
  port: number;
  dataFolder: string;
  createEngine: (library: Library) => Engine;
  arxiv?: Arxiv;
  openAlex?: OpenAlex;
  log?: (message: string) => void;
  /** Serves the screen with live reload instead of the built files. */
  dev?: (server: Server) => Promise<{ handle: Handler; close(): Promise<void> }>;
}): Promise<RunningServer> {
  let handle: Handler = (_request, response) => refuse(response, 503, 'starting', 'Outpost is starting.');
  const server = createServer((request, response) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
    // Live reload needs inline scripts, so the policy covers only the real app.
    if (!dev) response.setHeader('content-security-policy', CONTENT_POLICY);
    const refused = refusal(request.headers, (server.address() as AddressInfo).port);
    if (refused) refuse(response, 403, 'refused', refused);
    else handle(request, response);
  });

  // Take the port first: if Outpost is already running, its database must be left alone.
  await listen(server, port);
  try {
    mkdirSync(dataFolder, { recursive: true, mode: 0o700 });
    const file = join(dataFolder, 'outpost.db');
    // The folder may already exist and be readable by others, so protect the file itself too.
    closeSync(openSync(file, 'a', 0o600));
    chmodSync(file, 0o600);
    const db = new Database(file);
    if (db.isNew) db.createBot(SCOUT);
    db.markInterrupted();
    const engine = createEngine({
      papers: (chatId) => db.papersIn(chatId),
      add: (chatId, paper) => chats.addFoundPaper(chatId, paper),
      search: (chatId, query) => chats.searchForBot(chatId, query),
      notes: (chatId) => reader.notesForBot(db.papersIn(chatId)),
    });
    const events = new EventHub();
    const emit = (event: ServerEvent) => events.send(event);
    const closing = new AbortController();
    const reader = new Reader(db, arxiv, new PaperFiles(join(dataFolder, 'papers')), emit, log, closing.signal);
    const chats = new Chats(db, engine, arxiv, openAlex, emit, log, (papers) => reader.forget(papers));
    const files = new StaticFiles(join(PROJECT, 'dist'), join(PROJECT, 'assets/placeholder'));
    const app = createApp({ chats, reader, engine, events, files, dataFolder, log });
    const appHandler = getRequestListener(app.fetch) as Handler;
    const screen = await dev?.(server);
    handle = (request, response) =>
      screen && !/^\/(api|characters)\//.test(request.url ?? '')
        ? screen.handle(request, response)
        : appHandler(request, response);

    let closed: Promise<void> | undefined;
    return {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      close: () =>
        (closed ??= (async () => {
          closing.abort();
          await chats.close();
          events.close();
          await screen?.close();
          server.closeAllConnections();
          await new Promise((done) => server.close(done));
          db.close();
        })()),
    };
  } catch (error) {
    server.close();
    throw error;
  }
}

function refuse(response: ServerResponse, status: number, code: string, message: string): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code, message } }));
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(error.code === 'EADDRINUSE'
        ? new Error(`Port ${port} is taken. Outpost may already be running: http://127.0.0.1:${port}\n` +
            'To use another port, set OUTPOST_PORT.')
        : error);
    });
    server.listen(port, '127.0.0.1', resolve);
  });
}
