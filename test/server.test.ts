import { randomUUID } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { chmodSync, cpSync, mkdtempSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startServer, type RunningServer } from '../src/server/server.ts';
import { messageText, type Bot, type Message, type MessagePage, type ServerEvent } from '../src/shared/types.ts';
import { Arxiv } from '../src/server/arxiv.ts';
import { ChatFeed } from '../src/web/chat-feed.ts';
import { FakeArxiv } from './fake-arxiv.ts';
import { FakeEngine } from './fake-engine.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const newFolder = () => join(mkdtempSync(join(tmpdir(), 'outpost-test-')), 'data');

async function boot(dataFolder = newFolder()) {
  const engine = new FakeEngine();
  const server: RunningServer = await startServer({ port: 0, dataFolder, engine, log: () => {} });
  cleanups.push(() => server.close());
  const call = async <T = unknown>(method: string, path: string, body?: unknown) => {
    const response = await fetch(`${server.url}/api${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
  };
  const bots = async () => (await call<Bot[]>('GET', '/bots')).body;
  const messages = async (id: string, query = '') => (await call<MessagePage>('GET', `/bots/${id}/messages${query}`)).body;
  const send = (id: string, text: string, messageId: string = randomUUID()) =>
    call<{ user: Message; bot: Message }>('POST', `/bots/${id}/messages`, { id: messageId, text });
  const settled = (id: string) =>
    vi.waitFor(async () => {
      const last = (await messages(id)).messages.at(-1)!;
      expect(last.status).not.toBe('streaming');
      return last;
    });
  return { engine, server, dataFolder, call, bots, messages, send, settled };
}
type App = Awaited<ReturnType<typeof boot>>;

const newBot = { name: 'Rhymer', role: 'Poet', shape: 'cloud', colour: 'pink', model: 'haiku', instructions: 'Rhyme.' };
const scout = async (app: App) => (await app.bots()).find((bot) => bot.name === 'Scout')!;

/** Reads the live event stream, as a browser tab does. */
async function listen(app: App, onEvent: (event: ServerEvent) => void) {
  const abort = new AbortController();
  cleanups.push(() => abort.abort());
  const response = await fetch(`${app.server.url}/api/events`, { signal: abort.signal });
  void (async () => {
    let text = '';
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
      const pieces = (text += chunk).split('\n\n');
      text = pieces.pop()!;
      for (const piece of pieces) if (piece.startsWith('data: ')) onEvent(JSON.parse(piece.slice(6)));
    }
  })().catch(() => {});
}

describe('bots', () => {
  it('starts with Scout, in a private folder', async () => {
    const app = await boot();
    expect(await app.bots()).toMatchObject([
      { name: 'Scout', role: 'Research', shape: 'diamond', colour: 'blue', model: 'sonnet', replying: false, lastMessage: null },
    ]);
    expect(statSync(app.dataFolder).mode & 0o777).toBe(0o700);
  });

  it('keeps messages private in a folder that already exists', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'outpost-shared-'));
    chmodSync(folder, 0o755);
    await boot(folder);
    for (const file of ['outpost.db', 'outpost.db-wal']) {
      expect(statSync(join(folder, file)).mode & 0o077).toBe(0);
    }
  });

  it('creates, edits and lists bots, and tells open tabs', async () => {
    const app = await boot();
    const seen: ServerEvent[] = [];
    await listen(app, (event) => seen.push(event));
    const created = await app.call<Bot>('POST', '/bots', newBot);
    expect(created).toMatchObject({ status: 201, body: newBot });
    const edited = await app.call<Bot>('PATCH', `/bots/${created.body.id}`, { instructions: 'Haiku only.' });
    expect(edited.body).toMatchObject({ name: 'Rhymer', instructions: 'Haiku only.' });
    expect((await app.bots()).map((bot) => bot.name).sort()).toEqual(['Rhymer', 'Scout']);
    await vi.waitFor(() => expect(seen).toContainEqual({ type: 'bot', bot: edited.body }));
  });

  it.each([
    { name: ' ' }, { name: 'x'.repeat(41) }, { role: 'x'.repeat(41) }, { instructions: 'x'.repeat(8001) },
    { shape: 'blob' }, { colour: '#fff' }, { model: 'gpt' },
  ])('refuses %o', async (bad) => {
    const app = await boot();
    const answer = await app.call<{ error: { code: string } }>('POST', '/bots', { ...newBot, ...bad });
    expect(answer).toMatchObject({ status: 400, body: { error: { code: 'invalid' } } });
  });

  it('deletes a bot, its chats and Claude Code\'s copies, for good', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'one'); app.engine.finish(); await app.settled(id);
    await app.call('POST', `/bots/${id}/start-fresh`);
    await app.send(id, 'two');
    expect((await app.call('DELETE', `/bots/${id}`)).status).toBe(204);
    expect(app.engine.deleted).toEqual(['session-1', 'session-2']);
    expect((await app.call('GET', `/bots/${id}/messages`)).status).toBe(404);
    await app.server.close();
    expect(await (await boot(app.dataFolder)).bots()).toEqual([]);
  });
});

describe('Claude Code\'s saved copies', () => {
  it('keeps the bot if a copy cannot be deleted, so delete can be tried again', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'one'); app.engine.finish(); await app.settled(id);
    app.engine.deleteFails = true;
    expect(await app.call('DELETE', `/bots/${id}`)).toMatchObject({ status: 503, body: { error: { code: 'delete_failed' } } });
    expect(await app.bots()).toHaveLength(1);
    app.engine.deleteFails = false;
    expect((await app.call('DELETE', `/bots/${id}`)).status).toBe(204);
    expect(app.engine.deleted).toEqual(['session-1']);
  });

  it('deletes a copy once the chat has moved to a new session', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'one'); app.engine.finish(); await app.settled(id);
    await app.send(id, 'two'); app.engine.replaceSession('new-session'); app.engine.finish(); await app.settled(id);
    expect(app.engine.deleted).toEqual(['session-1']);
    await app.send(id, 'three');
    expect(app.engine.turns[2]!.sessionId).toBe('new-session');
  });
});

describe('chats', () => {
  it('survives a restart and continues the session', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'hello'); app.engine.say('Hi!'); app.engine.finish(); await app.settled(id);
    await app.server.close();
    const again = await boot(app.dataFolder);
    expect((await again.messages(id)).messages.map((m) => messageText(m.parts))).toEqual(['hello', 'Hi!']);
    expect((await scout(again)).lastMessage).toMatchObject({ sender: 'bot', text: 'Hi!' });
    await again.send(id, 'more');
    expect(again.engine.turns[0]).toMatchObject({
      sessionId: 'session-1', text: 'more', model: 'sonnet',
      history: [{ from: 'user', text: 'hello' }, { from: 'bot', text: 'Hi!' }],
    });
  });

  it('lets two bots reply at once and stops only one', async () => {
    const app = await boot();
    const { id: a } = await scout(app);
    const { id: b } = (await app.call<Bot>('POST', '/bots', newBot)).body;
    await app.send(a, 'a'); await app.send(b, 'b');
    app.engine.say('partial', 0); app.engine.say('still ', 1);
    expect((await app.bots()).every((bot) => bot.replying)).toBe(true);
    await app.call('POST', `/bots/${a}/stop`);
    const stopped = await app.settled(a);
    expect([stopped.status, messageText(stopped.parts)]).toEqual(['stopped', 'partial']);
    app.engine.say('going', 1); app.engine.finish(1);
    const finished = await app.settled(b);
    expect([finished.status, messageText(finished.parts)]).toEqual(['complete', 'still going']);
  });

  it('sends a repeated message once and refuses a second during a reply', async () => {
    const app = await boot();
    const { id } = await scout(app);
    const messageId = randomUUID();
    const [first, second] = [await app.send(id, 'hello', messageId), await app.send(id, 'hello', messageId)];
    expect(second.body.bot.id).toBe(first.body.bot.id);
    expect(app.engine.turns).toHaveLength(1);
    app.engine.finish(); await app.settled(id);
    await app.send(id, 'later');
    expect((await app.send(id, 'hello', messageId)).body.bot.id).toBe(first.body.bot.id);
    expect(await app.send(id, 'again')).toMatchObject({ status: 409, body: { error: { code: 'busy' } } });
  });

  it('refuses empty and oversized messages', async () => {
    const app = await boot();
    const { id } = await scout(app);
    expect((await app.send(id, '  ')).status).toBe(400);
    expect((await app.send(id, 'x'.repeat(50_001))).status).toBe(400);
    expect((await app.send(randomUUID(), 'hi')).status).toBe(404);
  });

  it('stores why a reply failed', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'hi');
    app.engine.finish(-1, { outcome: 'failed', error: { code: 'offline', message: 'No internet.' } });
    expect(await app.settled(id)).toMatchObject({ status: 'failed', error: { code: 'offline' } });
  });

  it('starts fresh: stops the reply, forgets the session, empties the chat', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'secret'); app.engine.say('partial');
    expect((await app.call('POST', `/bots/${id}/start-fresh`)).status).toBe(204);
    expect(await app.messages(id)).toEqual({ messages: [], hasMore: false });
    expect(app.engine.deleted).toEqual([]);
    await app.send(id, 'new');
    expect(app.engine.turns[1]).toMatchObject({ sessionId: null, history: [] });
    expect(app.engine.turns[1]!.chatId).not.toBe(app.engine.turns[0]!.chatId);
  });

  it('marks a reply interrupted after a forced quit, then accepts another', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'hi'); app.engine.say('Half a');
    // A copy of the folder mid-reply is what a killed process leaves behind.
    const copy = newFolder();
    await vi.waitFor(async () => {
      cpSync(app.dataFolder, copy, { recursive: true });
      const again = await boot(copy);
      const last = (await again.messages(id)).messages.at(-1)!;
      const text = messageText(last.parts);
      if (text !== 'Half a') await again.server.close();
      expect([last.status, text]).toEqual(['interrupted', 'Half a']);
      expect((await again.send(id, 'next')).status).toBe(202);
    }, { timeout: 4000, interval: 400 });
  });

  it('keeps partial text when closed normally', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'hi'); app.engine.say('Half');
    await vi.waitFor(async () => expect(messageText((await app.messages(id)).messages.at(-1)!.parts)).toBe('Half'));
    await app.server.close();
    const last = (await (await boot(app.dataFolder)).messages(id)).messages.at(-1)!;
    expect([last.status, messageText(last.parts)]).toEqual(['interrupted', 'Half']);
  });

  it('pages through older messages', async () => {
    const app = await boot();
    const { id } = await scout(app);
    for (let i = 0; i < 30; i++) { await app.send(id, `n${i}`); app.engine.finish(); await app.settled(id); }
    const newest = await app.messages(id);
    expect([newest.messages.length, newest.hasMore]).toEqual([50, true]);
    const older = await app.messages(id, `?before=${newest.messages[0]!.seq}`);
    expect([older.messages.length, older.hasMore]).toEqual([10, false]);
    expect(messageText(older.messages[0]!.parts)).toBe('n0');
  });
});

describe('papers', () => {
  it('leaves nothing attached to a long-lived signal after a download', async () => {
    const { signal } = new AbortController();
    const arxiv = new Arxiv({ gapMs: 1, fetch: new FakeArxiv().fetch });
    for (let n = 0; n < 3; n++) await arxiv.describe({ id: '2405.20233', version: null }, signal);
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
  });

  it('spaces out requests to arXiv', async () => {
    const times: number[] = [];
    const fake = new FakeArxiv();
    const arxiv = new Arxiv({ gapMs: 40, fetch: (url, options) => { times.push(Date.now()); return fake.fetch(url, options); } });
    const signal = new AbortController().signal;
    await Promise.all(['2405.20233', '1412.6980'].map((id) => arxiv.describe({ id, version: null }, signal)));
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(38);
  });
});

describe('retry', () => {
  const retry = (app: App, id: string, messageId: string) => app.call('POST', `/bots/${id}/messages/${messageId}/retry`);

  it('answers an interrupted message again, in place', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'first'); app.engine.say('one'); app.engine.finish(); await app.settled(id);
    await app.send(id, 'second'); app.engine.say('Half');
    await app.server.close();
    const again = await boot(app.dataFolder);
    const cut = (await again.messages(id)).messages.at(-1)!;
    expect(cut.status).toBe('interrupted');
    expect((await retry(again, id, cut.id)).status).toBe(202);
    expect(again.engine.turns[0]).toMatchObject({
      text: 'second', sessionId: 'session-1', history: [{ from: 'user', text: 'first' }, { from: 'bot', text: 'one' }],
    });
    again.engine.say('Whole'); again.engine.finish();
    const done = await again.settled(id);
    expect([done.id, done.status, done.error, messageText(done.parts)]).toEqual([cut.id, 'complete', null, 'Whole']);
    expect((await again.messages(id)).messages).toHaveLength(4);
  });

  it('refuses finished, older or busy replies', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'a'); app.engine.finish(-1, { outcome: 'failed', error: { code: 'unknown', message: 'x' } });
    const older = await app.settled(id);
    await app.send(id, 'b');
    expect((await retry(app, id, older.id)).status).toBe(409);
    app.engine.finish();
    const finished = await app.settled(id);
    expect((await retry(app, id, older.id)).status).toBe(409);
    expect((await retry(app, id, finished.id)).status).toBe(409);
  });
});

describe('live updates', () => {
  async function tab(app: App, id: string) {
    const feed = new ChatFeed(id, (query) => app.messages(id, query));
    let events = 0;
    await listen(app, (event) => { events++; feed.handle(event); });
    return { feed, text: () => messageText(feed.messages.at(-1)?.parts ?? []), events: () => events };
  }

  it('gives tabs that join or reconnect mid-reply the exact text', async () => {
    const app = await boot();
    const { id } = await scout(app);
    const early = await tab(app, id);
    await early.feed.load();
    await app.send(id, 'count');
    let expected = '';
    const say = (n: number) => { const piece = `${n} `; expected += piece; app.engine.say(piece); };
    for (let n = 0; n < 50; n++) say(n);
    const late = await tab(app, id);
    const loading = late.feed.load();
    for (let n = 50; n < 100; n++) say(n);
    await loading;
    const reloading = early.feed.load();
    for (let n = 100; n < 150; n++) say(n);
    app.engine.finish();
    await reloading;
    await vi.waitFor(() => {
      for (const one of [early, late]) {
        expect(one.feed.messages.at(-1)!.status).toBe('complete');
        expect(one.text()).toBe(expected);
      }
    });
  });

  it('drops updates from the old chat when it is started fresh during a load', async () => {
    const app = await boot();
    const { id } = await scout(app);
    const { body } = await app.send(id, 'old');
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const feed = new ChatFeed(id, async () => { await gate; return { messages: [], hasMore: false }; });
    const loading = feed.load();
    feed.handle({ type: 'message', botId: id, message: body.bot });
    feed.handle({ type: 'chat-reset', botId: id });
    release();
    await loading;
    await vi.waitFor(() => expect(feed.state).toBe('ready'));
    expect(feed.messages).toEqual([]);
  });

  it('reloads after missing a change', async () => {
    const app = await boot();
    const { id } = await scout(app);
    const feed = new ChatFeed(id, (query) => app.messages(id, query));
    let changes = 0;
    await listen(app, (event) => { if (event.type !== 'message-change' || ++changes !== 3) feed.handle(event); });
    await feed.load();
    await app.send(id, 'go');
    for (const letter of 'abcdef') app.engine.say(letter);
    await vi.waitFor(() => expect(messageText(feed.messages.at(-1)?.parts ?? [])).toBe('abcdef'));
  });
});

describe('local security', () => {
  const raw = (app: App, headers: Record<string, string>, method = 'GET', path = '/api/bots', body = '') =>
    new Promise<number>((resolve, reject) => {
      const { hostname, port } = new URL(app.server.url);
      request({ hostname, port, path, method, headers }, (r) => { r.resume(); resolve(r.statusCode!); })
        .on('error', reject).end(body);
    });

  it('accepts only its own address and pages', async () => {
    const app = await boot();
    const { port } = new URL(app.server.url);
    expect(await raw(app, { host: `localhost:${port}` })).toBe(200);
    expect(await raw(app, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' })).toBe(200);
    expect(await raw(app, { host: `evil.example:${port}` })).toBe(403);
    expect(await raw(app, { host: '127.0.0.1:1' })).toBe(403);
    expect(await raw(app, { origin: 'https://evil.example' })).toBe(403);
    expect(await raw(app, { origin: 'http://localhost:3000' })).toBe(403);
    expect(await raw(app, { origin: 'null' })).toBe(403);
    expect(await raw(app, { 'sec-fetch-site': 'same-site' })).toBe(403);
    expect(await raw(app, { 'content-type': 'text/plain' }, 'POST', '/api/bots', JSON.stringify(newBot))).toBe(415);
  });

  it('sends a strict content policy and no cross-site permission', async () => {
    const { headers } = await fetch(`${(await boot()).server.url}/api/bots`);
    expect(headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(headers.has('access-control-allow-origin')).toBe(false);
  });

  it('refuses a port in use without touching the data', async () => {
    const app = await boot();
    const folder = newFolder();
    await expect(startServer({
      port: Number(new URL(app.server.url).port), dataFolder: folder, engine: new FakeEngine(), log: () => {},
    })).rejects.toThrow(/already be running/);
    expect(() => statSync(folder)).toThrow();
  });
});

it('reports setup, data folder and models', async () => {
  const app = await boot();
  expect((await app.call('GET', '/status')).body).toMatchObject({ signedIn: true, dataFolder: app.dataFolder });
  expect((await app.call('GET', '/models')).body).toContainEqual({ id: 'haiku', name: 'Haiku 5.5' });
});
