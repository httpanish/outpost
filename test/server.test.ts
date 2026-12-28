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
import { DatabaseSync } from 'node:sqlite';
import type { Library } from '../src/engine/index.ts';
import { ChatFeed } from '../src/web/chat-feed.ts';
import { FakeArxiv } from './fake-arxiv.ts';
import { FakeEngine } from './fake-engine.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const newFolder = () => join(mkdtempSync(join(tmpdir(), 'outpost-test-')), 'data');

async function boot(dataFolder = newFolder()) {
  const engine = new FakeEngine();
  const arxiv = new FakeArxiv();
  let library!: Library;
  const server: RunningServer = await startServer({
    port: 0, dataFolder, log: () => {},
    createEngine: (given) => { library = given; return engine; },
    arxiv: new Arxiv({ fetch: arxiv.fetch, gapMs: 0 }),
  });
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
  return { engine, arxiv, library, server, dataFolder, call, bots, messages, send, settled };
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
  const LINK = 'https://arxiv.org/abs/2405.20233';
  const add = (app: App, id: string, link: string) => app.call<Message & { error: { code: string } }>('POST', `/bots/${id}/papers`, { link });

  it('adds a linked paper before replying, and lets only that chat read it', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, `What does ${LINK} claim?`);
    await vi.waitFor(() => expect(app.engine.turns).toHaveLength(1));
    const [user, bot] = (await app.messages(id)).messages;
    expect(user!.parts).toMatchObject([
      { type: 'text' },
      { type: 'paper', paper: { arxivId: '2405.20233', version: 2, title: 'Grokfast: Accelerated Grokking', authors: ['Jaerin Lee', 'Kyoung Mu Lee'], abstractOnly: false } },
    ]);
    expect(bot!.parts[0]).toMatchObject({ type: 'activity', label: 'Getting the paper from arXiv', state: 'done' });
    const [paper] = app.library.papers(app.engine.turns[0]!.chatId);
    expect(paper!.abstract).toBe('About $\\times 50$ & more.');
    expect(paper!.sections.map((section) => section.title)).toEqual(['1 Introduction', '2 Method', '2.1 Filter Design', 'References']);
    expect(paper!.sections[0]!.text).toMatch(/^Grokking is \$\\times 50\$ slower\. \[Note: A footnote\.\]/);
    expect(paper!.sections[2]!.text).toBe('We amplify slow gradients with a window of 100.\n\n$$g=h$$\n\nName | Steps\nGrokfast | 790');
    expect(JSON.stringify(paper)).not.toMatch(/junk|Report an issue|Site footer|Contents/);
    const other = (await app.call<Bot>('POST', '/bots', newBot)).body;
    await app.send(other.id, 'hi');
    expect(app.library.papers(app.engine.turns[1]!.chatId)).toEqual([]);
  });

  it('adds a paper without asking the bot anything', async () => {
    const app = await boot();
    const { id } = await scout(app);
    const added = await add(app, id, LINK);
    expect(added).toMatchObject({ status: 201, body: { sender: 'user', status: 'complete', parts: [{ type: 'paper' }] } });
    expect(app.engine.turns).toEqual([]);
    expect((await scout(app)).lastMessage?.text).toBe('Added Grokfast: Accelerated Grokking');
    expect(await add(app, id, `${LINK}v2`)).toMatchObject({ status: 409, body: { error: { code: 'already_added' } } });
  });

  it.each([
    'https://arxiv.org/abs/2405.20233v2', 'http://www.arxiv.org/pdf/2405.20233v2.pdf', 'arxiv.org/html/2405.20233v2',
    'https://arxiv.org/pdf/2405.20233',
  ])('accepts %s, and reuses a saved version', async (link) => {
    const app = await boot();
    const other = (await app.call<Bot>('POST', '/bots', newBot)).body;
    await add(app, other.id, 'https://arxiv.org/abs/2405.20233');
    const before = app.arxiv.requests.length;
    expect((await add(app, (await scout(app)).id, link)).status).toBe(201);
    expect(app.arxiv.requests.slice(before).filter((url) => url.includes('/html/'))).toEqual([]);
  });

  it.each([['1412.6980', 'an empty web page'], ['math/0211159', 'no web page']])('saves the abstract of %s, which has %s', async (paperId) => {
    const app = await boot();
    const { id } = await scout(app);
    expect((await add(app, id, `https://arxiv.org/abs/${paperId}`)).body.parts).toMatchObject([{ paper: { arxivId: paperId, abstractOnly: true } }]);
  });

  it('explains links that do not work', async () => {
    const app = await boot();
    const { id } = await scout(app);
    expect(await add(app, id, 'https://example.com/abs/2405.20233')).toMatchObject({ status: 400, body: { error: { code: 'bad_link' } } });
    expect(await add(app, id, 'https://arxiv.org/abs/2405.99999')).toMatchObject({ status: 404, body: { error: { code: 'paper_not_found' } } });
    expect(await add(app, id, `${LINK}v99`)).toMatchObject({ status: 404 });
    app.arxiv.offline = true;
    expect(await add(app, id, LINK)).toMatchObject({ status: 503, body: { error: { code: 'arxiv_unavailable' } } });
    await app.send(id, `Read ${LINK}`);
    expect(await app.settled(id)).toMatchObject({ status: 'failed', error: { code: 'arxiv_unavailable' } });
    expect(app.engine.turns).toEqual([]);
    expect((await app.send(id, [1, 2, 3, 4, 5, 6].map((n) => `https://arxiv.org/abs/2405.0000${n}`).join(' '))).status).toBe(400);
  });

  it('lets a bot add papers it found, during its reply', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'Find the Grokfast paper');
    const { chatId } = app.engine.turns[0]!;
    expect(await app.library.add(chatId, 'arXiv:2405.20233')).toMatchObject({ title: 'Grokfast: Accelerated Grokking' });
    expect(app.library.papers(chatId)).toHaveLength(1);
    const requests = app.arxiv.requests.length;
    expect(await app.library.add(chatId, `${LINK}v2`)).toMatchObject({ version: 2 }); // Already in the chat.
    expect(app.arxiv.requests).toHaveLength(requests);
    app.engine.finish();
    expect((await app.settled(id)).parts).toMatchObject([{ type: 'text' }, { type: 'paper', paper: { arxivId: '2405.20233' } }]);
    await expect(app.library.add(chatId, '1412.6980')).rejects.toThrow('no longer replying');
  });

  it('limits what a bot can add, and explains failures to it', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'Find papers');
    const { chatId } = app.engine.turns[0]!;
    await expect(app.library.add(chatId, 'https://example.com/2405.20233')).rejects.toThrow("isn't an arXiv number");
    expect(app.arxiv.requests).toEqual([]);
    await expect(app.library.add(chatId, '2405.99999')).rejects.toThrow('arXiv has no paper');
    await app.library.add(chatId, '1412.6980');
    app.arxiv.offline = true;
    await expect(app.library.add(chatId, '2405.20233')).rejects.toThrow("can't get papers");
    app.arxiv.offline = false;
    await expect(app.library.add(chatId, '2405.20233')).rejects.toThrow('up to 3');
    app.engine.finish();
    await app.settled(id);
    await app.send(id, 'More');
    await app.library.add(chatId, '2405.20233');
    expect(app.library.papers(chatId)).toHaveLength(2);
  });

  it('saves nothing a bot was adding when it is stopped', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.arxiv.hold = new Promise(() => {});
    await app.send(id, 'Find it');
    const { chatId } = app.engine.turns[0]!;
    const adding = app.library.add(chatId, '2405.20233').catch((error: Error) => error);
    await vi.waitFor(() => expect(app.arxiv.requests).toHaveLength(1));
    await app.call('POST', `/bots/${id}/stop`);
    expect(await adding).toBeInstanceOf(Error);
    expect((await app.settled(id)).status).toBe('stopped');
    expect(app.library.papers(chatId)).toEqual([]);
  });

  it('counts only new papers towards the limit', async () => {
    const app = await boot();
    const { id } = await scout(app);
    const ids = [1, 2, 3, 4, 5, 6].map((n) => `2405.0000${n}`);
    for (const paper of ids) app.arxiv.papers.set(paper, { version: 1, title: paper });
    const links = ids.map((paper) => `https://arxiv.org/abs/${paper}`);
    await add(app, id, links[0]!);
    expect((await app.send(id, links.join(' '))).status).toBe(202);
  });

  it('keeps the papers it got when another link fails', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, `Compare ${LINK} and https://arxiv.org/abs/2405.99999`);
    expect(await app.settled(id)).toMatchObject({ status: 'failed', error: { code: 'paper_not_found' } });
    expect((await app.messages(id)).messages[0]!.parts).toMatchObject([{ type: 'text' }, { type: 'paper' }]);
    await app.send(id, `Just ${LINK}`);
    await vi.waitFor(() => expect(app.engine.turns).toHaveLength(1));
  });

  it.each(['delete', 'start fresh', 'close'])('saves no stray paper after %s during a download', async (action) => {
    const app = await boot();
    const { id } = await scout(app);
    let release = () => {};
    app.arxiv.hold = new Promise((resolve) => (release = resolve));
    const adding = action === 'close' ? app.send(id, LINK) : add(app, id, LINK);
    await vi.waitFor(() => expect(app.arxiv.requests).toHaveLength(1));
    if (action === 'delete') await app.call('DELETE', `/bots/${id}`);
    if (action === 'start fresh') await app.call('POST', `/bots/${id}/start-fresh`);
    if (action !== 'close') release();
    await adding;
    await app.server.close();
    release();
    const db = new DatabaseSync(join(app.dataFolder, 'outpost.db'));
    expect(db.prepare('SELECT count(*) AS n FROM papers').get()!.n).toBe(0);
    db.close();
  });

  it('cancels a linked download when Outpost closes', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.arxiv.hold = new Promise(() => {});
    await app.send(id, LINK);
    await vi.waitFor(() => expect(app.arxiv.signals).toHaveLength(1));
    await app.server.close();
    expect(app.arxiv.signals[0]!.aborted).toBe(true);
  });

  it('leaves nothing attached to a long-lived signal after a download', async () => {
    const { signal } = new AbortController();
    const arxiv = new Arxiv({ gapMs: 1, fetch: new FakeArxiv().fetch });
    for (let n = 0; n < 3; n++) await arxiv.describe({ id: '2405.20233', version: null }, signal);
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
  });

  it('stops while fetching a paper', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.arxiv.hold = new Promise(() => {});
    await app.send(id, `Read ${LINK}`);
    await app.call('POST', `/bots/${id}/stop`);
    expect((await app.settled(id)).status).toBe('stopped');
    expect(app.engine.turns).toEqual([]);
    app.arxiv.hold = null;
    await app.send(id, `Read ${LINK} again`);
    await vi.waitFor(() => expect(app.engine.turns).toHaveLength(1));
  });

  it('drops a paper that arrives after the chat was started fresh', async () => {
    const app = await boot();
    const { id } = await scout(app);
    let release = () => {};
    app.arxiv.hold = new Promise((resolve) => (release = resolve));
    const adding = add(app, id, LINK);
    await vi.waitFor(() => expect(app.arxiv.requests).toHaveLength(1));
    await app.call('POST', `/bots/${id}/start-fresh`);
    release();
    expect((await adding).status).toBe(409);
    expect((await app.messages(id)).messages).toEqual([]);
  });

  it('forgets papers on start fresh and removes unused ones on delete', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await add(app, id, LINK);
    await app.call('POST', `/bots/${id}/start-fresh`);
    await app.send(id, 'hi');
    expect(app.library.papers(app.engine.turns[0]!.chatId)).toEqual([]);
    await app.call('DELETE', `/bots/${id}`);
    await app.server.close();
    const db = new DatabaseSync(join(app.dataFolder, 'outpost.db'));
    expect(db.prepare('SELECT count(*) AS n FROM papers').get()!.n).toBe(0);
    db.close();
  });

  it('spaces out requests to arXiv', async () => {
    const times: number[] = [];
    const fake = new FakeArxiv();
    const arxiv = new Arxiv({ gapMs: 40, fetch: (url, options) => { times.push(Date.now()); return fake.fetch(url, options); } });
    const signal = new AbortController().signal;
    await Promise.all(['2405.20233', '1412.6980'].map((id) => arxiv.describe({ id, version: null }, signal)));
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(38);
  });

  it('upgrades a data folder from before papers', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'old message'); app.engine.finish(); await app.settled(id);
    await app.server.close();
    const db = new DatabaseSync(join(app.dataFolder, 'outpost.db'));
    db.exec('DROP TABLE conversation_papers; DROP TABLE papers; PRAGMA user_version = 1');
    db.close();
    const again = await boot(app.dataFolder);
    expect(await again.bots()).toHaveLength(1);
    expect((await add(again, id, LINK)).status).toBe(201);
    expect((await again.messages(id)).messages).toHaveLength(3);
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

  it('fetches the paper again after a failure', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.arxiv.offline = true;
    await app.send(id, 'Read https://arxiv.org/abs/2405.20233');
    const failed = await app.settled(id);
    app.arxiv.offline = false;
    await retry(app, id, failed.id);
    await vi.waitFor(() => expect(app.engine.turns).toHaveLength(1));
    expect((await app.messages(id)).messages[0]!.parts).toHaveLength(2);
  });

  it('keeps cards for papers the bot added', async () => {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'Find it');
    await app.library.add(app.engine.turns[0]!.chatId, '2405.20233');
    app.engine.say('Half');
    app.engine.finish(-1, { outcome: 'failed', error: { code: 'unknown', message: 'x' } });
    const failed = await app.settled(id);
    expect((await retry(app, id, failed.id)).body).toMatchObject({ parts: [{ type: 'paper' }] });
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
      port: Number(new URL(app.server.url).port), dataFolder: folder, createEngine: () => new FakeEngine(), log: () => {},
    })).rejects.toThrow(/already be running/);
    expect(() => statSync(folder)).toThrow();
  });
});

it('reports setup, data folder and models', async () => {
  const app = await boot();
  expect((await app.call('GET', '/status')).body).toMatchObject({ signedIn: true, dataFolder: app.dataFolder });
  expect((await app.call('GET', '/models')).body).toContainEqual({ id: 'haiku', name: 'Haiku 5.5' });
});
