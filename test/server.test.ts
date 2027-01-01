import { randomUUID } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { chmodSync, cpSync, existsSync, mkdtempSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startServer, type RunningServer } from '../src/server/server.ts';
import { messageText, type Bot, type Message, type ChatPage, type PaperStatus, type ServerEvent } from '../src/shared/types.ts';
import { Arxiv } from '../src/server/arxiv.ts';
import { passageText, type Note, type Passage, type PlacedNote, type ReaderPage, type SavedPaper } from '../src/shared/reader.ts';
import { OpenAlex } from '../src/server/openalex.ts';
import { DatabaseSync } from 'node:sqlite';
import type { Library } from '../src/engine/index.ts';
import { ChatFeed } from '../src/web/chat-feed.ts';
import { FakeArxiv } from './fake-arxiv.ts';
import { FakeEngine } from './fake-engine.ts';
import { FakeOpenAlex, GROKFAST } from './fake-openalex.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const newFolder = () => join(mkdtempSync(join(tmpdir(), 'outpost-test-')), 'data');

async function boot(dataFolder = newFolder()) {
  const engine = new FakeEngine();
  const arxiv = new FakeArxiv();
  const openAlex = new FakeOpenAlex();
  const logged: string[] = [];
  let library!: Library;
  const server: RunningServer = await startServer({
    port: 0, dataFolder, log: (message) => logged.push(message),
    createEngine: (given) => { library = given; return engine; },
    arxiv: new Arxiv({ fetch: arxiv.fetch, gapMs: 0 }),
    openAlex: new OpenAlex({ fetch: openAlex.fetch }),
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
  const messages = async (id: string, query = '') => (await call<ChatPage>('GET', `/bots/${id}/messages${query}`)).body;
  const send = (id: string, text: string, messageId: string = randomUUID()) =>
    call<{ user: Message; bot: Message }>('POST', `/bots/${id}/messages`, { id: messageId, text });
  const settled = (id: string) =>
    vi.waitFor(async () => {
      const last = (await messages(id)).messages.at(-1)!;
      expect(last.status).not.toBe('streaming');
      return last;
    });
  return { engine, arxiv, openAlex, logged, library, server, dataFolder, call, bots, messages, send, settled };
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
    expect(await app.messages(id)).toEqual({ messages: [], hasMore: false, statuses: [] });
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
    db.exec('DROP TABLE notes; DROP TABLE paper_statuses; DROP TABLE conversation_papers; DROP TABLE papers; PRAGMA user_version = 1');
    db.close();
    const again = await boot(app.dataFolder);
    expect(await again.bots()).toHaveLength(1);
    expect((await add(again, id, LINK)).status).toBe(201);
    expect((await again.messages(id)).messages).toHaveLength(3);
  });
});

describe('paper search by a bot', () => {
  async function asked() {
    const app = await boot();
    const { id } = await scout(app);
    await app.send(id, 'Find papers');
    const { chatId } = app.engine.turns[0]!;
    return { app, id, chatId, search: (query: string) => app.library.search(chatId, query) };
  }

  it('returns arXiv papers, with the year from their number', async () => {
    const { app, search } = await asked();
    app.openAlex.results = [GROKFAST, { title: 'The Large-N Limit', arxiv: 'hep-th/9711200', citations: 9, pulled: true }];
    expect(await search('faster & "grokking"')).toEqual([
      {
        arxivId: '2405.20233', title: GROKFAST.title, year: 2024, citations: 61, notice: 'none',
        authors: ['Jaerin Lee', 'Bong Gyun Kang', 'Kihoon Kim', 'Kyoung Mu Lee'], abstract: 'One the puzzling of the grokking',
      },
      { arxivId: 'hep-th/9711200', title: 'The Large-N Limit', year: 1997, citations: 9, notice: 'withdrawn', authors: [], abstract: null },
    ]);
    const [url] = app.openAlex.requests;
    expect(url!.origin).toBe('https://api.openalex.org');
    expect(url!.searchParams.get('search')).toBe('faster & "grokking"');
    expect(url!.searchParams.get('include_pulled')).toBe('true');
    expect(app.openAlex.userAgents).toEqual(['Outpost/0.1']);
  });

  it('skips repeats and papers without an arXiv number, and stops at 8', async () => {
    const { app, search } = await asked();
    const many = Array.from({ length: 12 }, (_, n) => ({ title: `Paper ${n}`, arxiv: `2401.000${n + 10}` }));
    app.openAlex.results = [GROKFAST, { title: 'Lost' }, { ...GROKFAST, arxiv: '2405.20233v1' }, ...many];
    const titles = (await search('x')).map((paper) => paper.title);
    expect(titles).toEqual([GROKFAST.title, ...many.slice(0, 7).map((paper) => paper.title)]);
  });

  it('allows 3 searches in a reply', async () => {
    const { app, id, search } = await asked();
    for (let n = 0; n < 3; n++) expect(await search('x')).toEqual([]);
    await expect(search('x')).rejects.toThrow('up to 3 times');
    expect(app.openAlex.searches()).toHaveLength(3);
    app.engine.finish();
    await app.settled(id);
    await expect(search('x')).rejects.toThrow('no longer replying');
    await app.send(id, 'More');
    expect(await search('x')).toEqual([]);
  });

  it('explains failures to the bot, and keeps the query out of the log', async () => {
    const { app, search } = await asked();
    app.openAlex.offline = true;
    await expect(search('secret topic')).rejects.toThrow("Paper search isn't available right now. Search the web instead.");
    app.openAlex.offline = false;
    app.openAlex.busy = true;
    await expect(search('secret topic')).rejects.toThrow("isn't available right now");
    expect(app.logged.join()).toContain('OpenAlex');
    expect(app.logged.join()).not.toContain('secret');
  });

  it('stops asking once the daily allowance is used, until it refills', async () => {
    const { app, id, search } = await asked();
    cleanups.push(() => vi.useRealTimers());
    vi.useFakeTimers({ toFake: ['Date'] });
    app.openAlex.refillsIn = 600;
    await expect(search('x')).rejects.toThrow('daily limit');
    app.openAlex.refillsIn = null;
    await expect(search('x')).rejects.toThrow('daily limit');
    expect(app.openAlex.searches()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 601_000);
    expect(await search('x')).toEqual([]);
    app.engine.finish();
    await app.settled(id);
  });

  it('is cancelled by Stop', async () => {
    const { app, id, search } = await asked();
    app.openAlex.hold = new Promise(() => {});
    const searching = search('x').catch((error: Error) => error.message);
    await vi.waitFor(() => expect(app.openAlex.requests).toHaveLength(1));
    await app.call('POST', `/bots/${id}/stop`);
    expect(await searching).toContain('no longer replying');
    expect((await app.settled(id)).status).toBe('stopped');
  });
});

describe('paper search by the user', () => {
  type Found = { arxivId: string; added: boolean }[] & { error: { code: string; message: string } };
  const search = (app: App, id: string, query: string) =>
    app.call<Found>('GET', `/bots/${id}/papers/search?query=${encodeURIComponent(query)}`);

  it('marks papers already in the chat, and asks the bot nothing', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.openAlex.results = [GROKFAST, { title: 'Adam', arxiv: '1412.6980' }];
    await app.call('POST', `/bots/${id}/papers`, { link: '1412.6980' });
    const found = await search(app, id, ' fast & slow ');
    expect(found.status).toBe(200);
    expect(found.body.map(({ arxivId, added }) => [arxivId, added])).toEqual([['2405.20233', false], ['1412.6980', true]]);
    expect(app.openAlex.searches()[0]!.searchParams.get('search')).toBe('fast & slow');
    expect(app.engine.turns).toEqual([]);
    for (let n = 0; n < 4; n++) expect((await search(app, id, 'x')).status).toBe(200);
  });

  it('explains what went wrong', async () => {
    const app = await boot();
    const { id } = await scout(app);
    expect((await search(app, id, ' ')).status).toBe(400);
    expect((await search(app, id, 'x'.repeat(201))).status).toBe(400);
    expect((await search(app, 'nobody', 'x')).status).toBe(404);
    expect(app.openAlex.requests).toEqual([]);
    app.openAlex.offline = true;
    expect(await search(app, id, 'x')).toMatchObject({ status: 503, body: { error: {
      code: 'search_unavailable', message: "Paper search isn't available right now. You can still paste an arXiv link.",
    } } });
    app.openAlex.offline = false;
    app.openAlex.refillsIn = 60;
    expect(await search(app, id, 'x')).toMatchObject({ status: 503, body: { error: {
      code: 'search_limit', message: 'Paper search has reached its daily limit. You can still paste an arXiv link.',
    } } });
  });

  it('stops when the form is closed', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.openAlex.hold = new Promise(() => {});
    const closing = new AbortController();
    const searching = fetch(`${app.server.url}/api/bots/${id}/papers/search?query=x`, { signal: closing.signal }).catch(() => 'closed');
    await vi.waitFor(() => expect(app.openAlex.signals).toHaveLength(1));
    closing.abort();
    expect(await searching).toBe('closed');
    await vi.waitFor(() => expect(app.openAlex.signals[0]!.aborted).toBe(true));
    expect(app.logged).toEqual([]);
  });
});

describe('paper status', () => {
  const ID = '2405.20233';
  const LINK = `https://arxiv.org/abs/${ID}`;
  const add = (app: App, id: string, link = LINK) => app.call('POST', `/bots/${id}/papers`, { link });
  const DAY = 24 * 60 * 60_000;
  /** Moves the clock without holding up timers. */
  const later = (ms: number) => {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    cleanups.push(() => vi.useRealTimers());
    vi.setSystemTime(now + ms);
  };
  const saved = async (app: App) => {
    await app.server.close();
    const db = new DatabaseSync(join(app.dataFolder, 'outpost.db'));
    const rows = db.prepare('SELECT * FROM paper_statuses').all();
    db.close();
    return rows;
  };

  it.each([
    [{ pulled: true, retracted: true, notice: 'https://openalex.org/W3134090340' }, 'retracted', 'https://openalex.org/W3134090340'],
    [{ pulled: true }, 'withdrawn', 'https://openalex.org/W4399270715'],
    [{ pulled: true, notice: 'javascript:alert(1)' }, 'withdrawn', 'https://openalex.org/W4399270715'],
    [{ retracted: true }, 'retraction_notice', 'https://openalex.org/W4399270715'],
    [{}, 'none', 'https://openalex.org/W4399270715'],
    [null, 'unknown', null],
  ] as const)('checks an added paper: %j is %s', async (flags, notice, detailsUrl) => {
    const app = await boot();
    const { id } = await scout(app);
    if (flags) app.openAlex.works.set(ID, { ...GROKFAST, ...flags });
    await add(app, id);
    expect((await app.messages(id)).statuses).toMatchObject([{ arxivId: ID, notice, detailsUrl }]);
    await app.send(id, 'hi');
    expect(app.library.papers(app.engine.turns[0]!.chatId)).toMatchObject([{ notice }]);
    expect(app.openAlex.lookups()).toHaveLength(1);
    expect(app.openAlex.searches()).toEqual([]);
  });

  it('tells a bot about a paper it adds, and tells open tabs', async () => {
    const app = await boot();
    const { id } = await scout(app);
    const events: ServerEvent[] = [];
    await listen(app, (event) => events.push(event));
    app.openAlex.works.set(ID, { ...GROKFAST, pulled: true, retracted: true });
    await app.send(id, 'Find it');
    expect(await app.library.add(app.engine.turns[0]!.chatId, ID)).toMatchObject({ notice: 'retracted' });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'paper-status', status: expect.objectContaining({ arxivId: ID, notice: 'retracted' }) }));
  });

  it('does not wait long for a slow check, then reports it', async () => {
    const app = await boot();
    const { id } = await scout(app);
    const events: PaperStatus[] = [];
    await listen(app, (event) => { if (event.type === 'paper-status') events.push(event.status); });
    let release = () => {};
    app.openAlex.hold = new Promise((resolve) => (release = resolve));
    app.openAlex.works.set(ID, { ...GROKFAST, pulled: true });
    expect((await add(app, id)).status).toBe(201);
    expect((await app.messages(id)).statuses).toEqual([]);
    expect(events).toEqual([]);
    release();
    await vi.waitFor(() => expect(events).toMatchObject([{ arxivId: ID, notice: 'withdrawn' }]));
    expect((await app.messages(id)).statuses).toMatchObject([{ notice: 'withdrawn' }]);
    expect(app.openAlex.lookups()).toHaveLength(1);
  });

  it('works without OpenAlex, says the status is unknown, and tries again after 10 minutes', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.openAlex.offline = true;
    app.openAlex.works.set(ID, GROKFAST);
    await app.send(id, `Read ${LINK}`);
    await vi.waitFor(() => expect(app.engine.turns).toHaveLength(1));
    expect((await app.messages(id)).statuses).toMatchObject([{ arxivId: ID, notice: 'unknown', checkedAt: 0 }]);
    app.openAlex.offline = false;
    await app.messages(id);
    expect(app.openAlex.lookups()).toHaveLength(1);
    later(11 * 60_000);
    await vi.waitFor(async () => expect((await app.messages(id)).statuses).toMatchObject([{ notice: 'none' }]));
    expect(app.openAlex.lookups()).toHaveLength(2);
  });

  it('checks again after a day when the chat is opened, and keeps the old status if that fails', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.openAlex.works.set(ID, GROKFAST);
    await add(app, id);
    later(DAY - 60_000);
    await app.messages(id);
    expect(app.openAlex.lookups()).toHaveLength(1);
    app.openAlex.offline = true;
    later(2 * 60_000);
    await app.messages(id);
    await vi.waitFor(() => expect(app.logged.join()).toContain('OpenAlex'));
    expect((await app.messages(id)).statuses).toMatchObject([{ notice: 'none' }]);
    app.openAlex.offline = false;
    app.openAlex.works.set(ID, { ...GROKFAST, pulled: true, retracted: true });
    later(11 * 60_000);
    await vi.waitFor(async () => expect((await app.messages(id)).statuses).toMatchObject([{ notice: 'retracted' }]));
    expect(app.openAlex.lookups()).toHaveLength(3);
  });

  it('checks papers from before this feature when their chat is opened, 4 at a time', async () => {
    const app = await boot();
    const { id } = await scout(app);
    const ids = [1, 2, 3, 4, 5, 6].map((n) => `2405.0000${n}`);
    for (const paper of ids) {
      app.arxiv.papers.set(paper, { version: 1, title: paper });
      await add(app, id, `https://arxiv.org/abs/${paper}`);
    }
    await app.server.close();
    const db = new DatabaseSync(join(app.dataFolder, 'outpost.db'));
    db.exec(`DROP TABLE notes; ALTER TABLE papers DROP COLUMN passages; ALTER TABLE papers DROP COLUMN targets; ALTER TABLE papers DROP COLUMN figures;
      DROP TABLE paper_statuses; PRAGMA user_version = 2`);
    db.close();
    const again = await boot(app.dataFolder);
    let release = () => {};
    again.openAlex.hold = new Promise((resolve) => (release = resolve));
    for (const paper of ids) again.openAlex.works.set(paper, { title: paper, arxiv: paper });
    await again.messages(id);
    await again.messages(id);
    await vi.waitFor(() => expect(again.openAlex.lookups()).toHaveLength(4));
    release();
    await vi.waitFor(async () => expect((await again.messages(id)).statuses).toHaveLength(6));
    expect(again.openAlex.lookups()).toHaveLength(6);
  });

  it('saves no status for a paper that never arrived, and removes it with the paper', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.openAlex.works.set('2405.99999', GROKFAST);
    expect((await add(app, id, 'https://arxiv.org/abs/2405.99999')).status).toBe(404);
    app.openAlex.works.set(ID, GROKFAST);
    await add(app, id);
    const other = (await app.call<Bot>('POST', '/bots', newBot)).body;
    await add(app, other.id);
    await app.call('DELETE', `/bots/${id}`);
    expect((await app.messages(other.id)).statuses).toHaveLength(1);
    await app.call('DELETE', `/bots/${other.id}`);
    expect(await saved(app)).toEqual([]);
  });

  it('closes cleanly during a check', async () => {
    const app = await boot();
    const { id } = await scout(app);
    app.openAlex.hold = new Promise(() => {});
    await add(app, id);
    await app.server.close();
    expect(app.logged).toEqual([]);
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

describe('reader', () => {
  const READ = 'https://arxiv.org/abs/2501.00001';
  const REF = '2501.00001v2';
  const add = (app: App, id: string, link = READ) => app.call<Message>('POST', `/bots/${id}/papers`, { link });
  const page = (app: App, ref = REF) => app.call<ReaderPage & { error: { code: string; message: string } }>('GET', `/papers/${encodeURIComponent(ref)}/reader`);
  const notes = async (app: App, ref = REF) => (await app.call<PlacedNote[]>('GET', `/papers/${encodeURIComponent(ref)}/notes`)).body;
  const note = (app: App, body: Record<string, unknown>, ref = REF) =>
    app.call<PlacedNote & { error: { code: string } }>('POST', `/papers/${encodeURIComponent(ref)}/notes`, body);
  async function ready() {
    const app = await boot();
    const { id } = await scout(app);
    await add(app, id);
    return { app, id };
  }

  it('shows a paper as passages with their arXiv IDs, after its abstract', async () => {
    const { app } = await ready();
    const { body } = await page(app);
    expect(body.paper).toMatchObject({ arxivId: '2501.00001', version: 2, title: 'Reading Test: A paper to read', abstractOnly: false });
    expect(body.passages.map((passage) => [passage.kind, passage.id, passageText(passage)])).toEqual([
      ['heading', null, 'Abstract'],
      ['paragraph', 'abstract', 'About $\\times 50$ & more.'],
      ['heading', 'S1', '1 Introduction'],
      ['paragraph', 'S1.p1', expect.stringMatching(/^Grokking takes many steps, about \$10\^\{5\}\$ of them\. \[Note: See the appendix\.\] This sentence pads/)],
      ['figure', 'S1.F1', 'Figure 1: Accuracy over time.'],
      ['heading', 'S2', '2 Method'],
      ['paragraph', 'S2.p1', 'The slow component of the gradient is responsible for generalization.'],
      ['equation', 'S2.E1', '$$g=h$$'],
      ['figure', 'S2.T1', 'Table 1: Steps.'],
      ['table', 'S2.T1.1', 'Name | Steps\nGrokfast | 790'],
      ['list', 'S2.I1', 'First idea.\nSecond idea.'],
      ['listing', null, 'def f(x):\n  return x'],
      ['paragraph', null, 'Training details.'],
      ['paragraph', 'S2.SS0.SSS0.Px1.p1', 'We train once.'],
      ['heading', 'S3', '3 Related work'],
      ['paragraph', 'S3.p1', 'Others saw this early [7, 12], and Power et al. named it. Lost: 99, odd, elsewhere. See 20.'],
      ['heading', 'bib', 'References'],
      ['list', null, '[7] Alethea Power. Grokking, as in [12]. arXiv preprint arXiv:2201.02177, 2022.\n'
        + '[12] Ada Lovelace. Notes on the Engine. 1843. Online.\n'
        + 'Xidong Feng. Tree search. 2024. External Links: 2309.17179, Link.'],
    ]);
    expect((body.passages[12] as Extract<Passage, { kind: 'paragraph' }>).runs).toEqual([{ text: 'Training details.', style: 'strong' }]);
    const { runs } = body.passages[3] as Extract<Passage, { kind: 'paragraph' }>;
    expect(runs.slice(0, 6)).toEqual([
      { text: 'Grokking takes ' }, { text: 'many', style: 'em' }, { text: ' steps, about ' }, { tex: '10^{5}' },
      { text: ' of them.' }, { note: [{ text: 'See the appendix.' }] },
    ]);
  });

  it('reads citations beside the text, and where each leads', async () => {
    const { app } = await ready();
    const { body } = await page(app);
    const { runs } = body.passages[15] as Extract<Passage, { kind: 'paragraph' }>;
    expect(runs).toEqual([
      { text: 'Others saw this early [' }, { text: '7', to: 'bib.bib7' }, { text: ', ' }, { text: '12', to: 'bib.bib12' }, { text: '], and ' },
      { text: 'Power ', to: 'bib.bib7' }, { text: 'et al.', style: 'em', to: 'bib.bib7' }, { text: ' named it. Lost: ' },
      { text: '99', to: 'bib.bib99' }, { text: ', ' }, { text: 'odd', to: 'constructor' }, { text: ', elsewhere. See ' }, { text: '20', to: 'bib.bib20' }, { text: '.' },
    ]);
    // An entry with no text isn't in the list, so it has no target.
    expect(body.targets).toEqual({
      'bib.bib7': { passage: 17, item: 0 }, 'bib.bib12': { passage: 17, item: 1 }, 'bib.bib20': { passage: 17, item: 2 },
    });
    await app.server.close();
    expect((await page(await boot(app.dataFolder))).body.targets).toEqual(body.targets);
  });

  it('finds what each mention leads to, whichever wrapper arXiv puts the ID on', async () => {
    const { app, id } = await ready();
    await add(app, id, 'https://arxiv.org/abs/2501.00003');
    const { body } = await page(app, '2501.00003v1');
    const shown = (id: string) => {
      const target = body.targets[id];
      return target && [target.passage, ...target.also ?? []].map((at) => {
        const passage = body.passages[at]!;
        return passage.kind === 'equation' ? [passage.tex, passage.number] : passageText(passage);
      });
    };
    expect({
      table: shown('S2.E1'), body: shown('S2.E2'), secondBody: shown('S2.E3'), group: shown('S2.E4'), row: shown('S2.E4.2'), split: shown('S2.E5'),
    }).toEqual({
      table: [['a=b', '(1)']], body: [['c=d', '(2)']], secondBody: [['e=f', '(3)']], group: [['p=q', '(4a)'], ['r=s', '(4b)']], row: [['r=s', '(4b)']],
      split: [['t=u', '(5)'], ['v=w', undefined]],
    });
    expect(shown('S3.F1')).toEqual(['Figure 1: Both runs.']);
    expect(shown('S3.F1.sf2')).toEqual(['Figure 1: Both runs.']);
    expect(shown('S3.T1')).toEqual(['Table 1: Scores, next to Figure 1.', 'Grokfast | 790']);
    expect(shown('S3.T2')).toEqual(['Table 2: A wide one.', expect.stringMatching(/^column0 \| .* \| column9$/)]);
    // arXiv sometimes leaves a table's rows beside its caption, in the figure around both.
    expect([shown('S3.F2'), shown('S3.T3')]).toEqual([['Figure 2: Stages.'], ['Table 3: Its rows are outside it.', 'Two stages']]);
    // Two floats side by side share a wrapper, which has the ID of only one of them.
    expect([shown('S3.F4'), shown('S3.F3.sf1')]).toEqual([['Figure 4: The second of two.'], ['Figure 3: The first of two.']]);
    expect([shown('alg1'), shown('alg2')]).toEqual([['Algorithm 1 Averaging'], ['Algorithm 2 Filtering']]);
    expect(shown('S2')).toEqual(['2 Method', 'The method starts here, as Figure 1 shows.']);
    expect(shown('S4')).toEqual(['4 Limits', 'We tried one model.']);
    expect(shown('S2.SS1')).toEqual(['2.1 Parts', 'There are two parts.']);
    expect(shown('Thmtheorem1')).toEqual(['Theorem 1.', 'Every filter is linear.']);
    expect(shown('S2.Px1')).toEqual(['Details.', 'There are two parts.']);
    expect(shown('S2.I1.i2')).toEqual(['One.\nTwo.']);
    expect([shown('S9.E9'), shown('S2.empty')]).toEqual([undefined, undefined]);
  });

  it('keeps equation numbers beside the plain text', async () => {
    const { app, id } = await ready();
    await add(app, id, 'https://arxiv.org/abs/2501.00003');
    const { body } = await page(app, '2501.00003v1');
    const equations = body.passages.filter((passage) => passage.kind === 'equation');
    expect(equations.map((passage) => [passageText(passage), passage.number])).toEqual([
      ['$$a=b$$', '(1)'], ['$$c=d$$', '(2)'], ['$$e=f$$', '(3)'], ['$$x=y$$', undefined], ['$$p=q$$', '(4a)'], ['$$r=s$$', '(4b)'],
      ['$$t=u$$', '(5)'], ['$$v=w$$', undefined],
    ]);
  });

  it('opens a paper saved before citations could be opened as it was', async () => {
    const { app } = await ready();
    await app.server.close();
    const db = new DatabaseSync(join(app.dataFolder, 'outpost.db'));
    db.exec('ALTER TABLE papers DROP COLUMN targets; PRAGMA user_version = 4');
    db.close();
    const again = await boot(app.dataFolder);
    const { body } = await page(again);
    expect(body.passages).toHaveLength(18);
    expect(body.targets).toEqual({});
    expect(again.arxiv.requests.filter((url) => url.endsWith('/html/2501.00001v2'))).toEqual([]);
  });

  it('gets figures from the paper\'s own web folder only, and tells open tabs', async () => {
    const { app } = await ready();
    const events: ServerEvent[] = [];
    await listen(app, (event) => events.push(event));
    const before = app.arxiv.requests.length;
    expect((await page(app)).body.figures).toEqual(['pending']);
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'paper-figure', paper: REF, index: 0, state: 'ready' }));
    expect(app.arxiv.requests.slice(before)).toEqual(['https://arxiv.org/html/2501.00001v2/curve.png']);
    expect((await page(app)).body.figures).toEqual(['ready']);
    const figure = await fetch(`${app.server.url}/api/papers/${REF}/figures/0`);
    expect([figure.status, figure.headers.get('content-type')]).toEqual([200, 'image/png']);
    expect((await fetch(`${app.server.url}/api/papers/${REF}/figures/1`)).status).toBe(404);
  });

  it('shows vector figures, which can run nothing, and marks drawings it cannot show', async () => {
    const app = await boot();
    const ref = '2501.00002v1';
    await add(app, (await scout(app)).id, 'https://arxiv.org/abs/2501.00002');
    expect((await page(app, ref)).body.passages.slice(-2)).toMatchObject([
      { kind: 'figure', id: 'S1.F1', images: [0] }, { kind: 'figure', id: 'S1.F2', images: [], missing: true },
    ]);
    await vi.waitFor(async () => expect((await page(app, ref)).body.figures).toEqual(['ready']));
    expect(app.arxiv.requests.at(-1)).toBe('https://arxiv.org/html/2501.00002v1/figs/plot.svg');
    const figure = await fetch(`${app.server.url}/api/papers/${ref}/figures/0`);
    expect(figure.headers.get('content-type')).toBe('image/svg+xml');
    expect(figure.headers.get('content-security-policy')).toMatch(/^default-src 'none';.*sandbox$/);
  });

  it('marks a figure that could not be fetched', async () => {
    const { app } = await ready();
    app.arxiv.brokenFigures.add('curve.png');
    await page(app);
    await vi.waitFor(async () => expect((await page(app)).body.figures).toEqual(['missing']));
  });

  it('opens a paper with no web version at its abstract, under an older number', async () => {
    const app = await boot();
    await add(app, (await scout(app)).id, 'https://arxiv.org/abs/math/0211159');
    const { body } = await page(app, 'math/0211159v1');
    expect(body.paper.abstractOnly).toBe(true);
    expect(body.passages.map((passage) => passage.id)).toEqual([null, 'abstract']);
    expect((await page(app, '2501.00001v9')).status).toBe(404);
  });

  it('gets the passages of a paper saved before the reader, once', async () => {
    const { app, id } = await ready();
    await app.server.close();
    const db = new DatabaseSync(join(app.dataFolder, 'outpost.db'));
    db.exec('UPDATE papers SET passages = NULL, figures = NULL');
    db.close();
    const again = await boot(app.dataFolder);
    again.arxiv.offline = true;
    expect((await page(again)).body.error).toEqual({
      code: 'arxiv_unavailable', message: "Outpost can't get this paper from arXiv right now. Check your internet connection, then try again.",
    });
    again.arxiv.offline = false;
    expect((await page(again)).body.passages).toHaveLength(18);
    const pages = () => again.arxiv.requests.filter((url) => url.endsWith('/html/2501.00001v2'));
    expect(pages()).toHaveLength(2);
    await page(again);
    expect(pages()).toHaveLength(2);
    expect((await again.messages(id)).messages).toHaveLength(1);
  });

  it('saves a note on a passage and finds it again after a restart', async () => {
    const { app } = await ready();
    const events: ServerEvent[] = [];
    await listen(app, (event) => events.push(event));
    const saved = await note(app, { passage: 6, start: 4, end: 18, text: 'Claimed, not shown.' });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({
      arxivId: '2501.00001', version: 2, passageId: 'S2.p1', sectionTitle: '2 Method',
      quote: 'slow component', before: 'The ', after: ' of the gradient is responsible ', text: 'Claimed, not shown.',
      place: { passage: 6, start: 4, end: 18 },
    });
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'notes', arxivId: '2501.00001' }));
    await app.server.close();
    const again = await boot(app.dataFolder);
    expect(await notes(again)).toMatchObject([{ id: saved.body.id, place: { passage: 6, start: 4, end: 18 }, originalSaved: true }]);
  });

  it('keeps a note as just a highlight, and edits and deletes it', async () => {
    const { app } = await ready();
    const { body: saved } = await note(app, { passage: 4, start: 10, end: 28, text: '' });
    expect(saved).toMatchObject({ quote: 'Accuracy over time', text: '', sectionTitle: '1 Introduction' });
    expect((await app.call<Note>('PATCH', `/notes/${saved.id}`, { text: '  Check the axes.  ' })).body.text).toBe('Check the axes.');
    expect((await app.call('DELETE', `/notes/${saved.id}`)).status).toBe(204);
    expect(await notes(app)).toEqual([]);
    expect((await app.call('PATCH', `/notes/${saved.id}`, { text: 'x' })).status).toBe(404);
  });

  it('refuses a quote that is not in its passage, too short or too long', async () => {
    const { app } = await ready();
    for (const body of [
      { passage: 99, start: 0, end: 5, text: '' },
      { passage: 6, start: 60, end: 90, text: '' },
      { passage: 6, start: 4, end: 6, text: '' },
      { passage: 3, start: 0, end: 501, text: '' },
      { passage: 6, start: 4, end: 18, text: 'x'.repeat(5_001) },
    ]) expect((await note(app, body)).status).toBe(400);
  });

  it('finds notes on another version where the passage is unchanged', async () => {
    const { app } = await ready();
    const other = (await app.call<Bot>('POST', '/bots', newBot)).body;
    await add(app, other.id, `${READ}v1`);
    await note(app, { passage: 4, start: 10, end: 28, text: 'Same in both.' });
    await note(app, { passage: 6, start: 4, end: 18, text: 'Only in v2.' });
    const v1 = await notes(app, '2501.00001v1');
    expect(v1.map(({ text, version, place }) => [text, version, place])).toEqual([
      ['Same in both.', 2, { passage: 4, start: 10, end: 28 }],
      ['Only in v2.', 2, null],
    ]);
    const written = (await note(app, { passage: 6, start: 44, end: 59, text: 'Odd choice.' }, '2501.00001v1')).body;
    expect(written.quote).toBe('λ = 5 for MNIST');
    expect((await notes(app)).find((one) => one.id === written.id)).toMatchObject({ version: 1, place: null, originalSaved: true });
  });

  it('tells a bot about notes on its chat\'s papers, and whether they are in its version', async () => {
    const { app, id } = await ready();
    await note(app, { passage: 6, start: 4, end: 18, text: 'Claimed, not shown.' });
    await note(app, { passage: 5, start: 2, end: 8, text: '' }); // Headings are in passages but not in what bots read.
    await app.send(id, 'what did I note?');
    const chatId = app.engine.turns.at(-1)!.chatId;
    expect(app.library.notes(chatId)).toMatchObject([{ paper: { arxivId: '2501.00001' }, notes: [
      { note: { quote: 'slow component', text: 'Claimed, not shown.' }, found: true },
      { note: { quote: 'Method' }, found: true },
    ] }]);
    app.engine.finish();
  });

  it('keeps noted papers and their notes when their bot is deleted, and removes other papers\' files', async () => {
    const app = await boot();
    const other = (await app.call<Bot>('POST', '/bots', newBot)).body;
    await add(app, other.id);
    await add(app, other.id, 'https://arxiv.org/abs/2405.20233');
    await note(app, { passage: 6, start: 4, end: 18, text: 'Keep me.' });
    for (const ref of [REF, '2405.20233v2']) expect((await app.call('POST', `/papers/${ref}/pdf`)).status).toBe(204);
    expect((await app.call('DELETE', `/bots/${other.id}`)).status).toBe(204);
    expect((await page(app)).status).toBe(200);
    expect(await notes(app)).toMatchObject([{ text: 'Keep me.' }]);
    expect((await fetch(`${app.server.url}/api/papers/${REF}/pdf`)).status).toBe(200);
    expect((await page(app, '2405.20233v2')).status).toBe(404);
    expect(existsSync(join(app.dataFolder, 'papers', '2405.20233v2'))).toBe(false);
    expect(existsSync(join(app.dataFolder, 'papers', REF))).toBe(true);
  });

  it('lists saved papers once each, noted first, with the bots that have them', async () => {
    const { app, id } = await ready();
    const other = (await app.call<Bot>('POST', '/bots', newBot)).body;
    await add(app, other.id, 'https://arxiv.org/abs/2405.20233');
    await add(app, other.id, 'https://arxiv.org/abs/2501.00001v1');
    const list = async () => (await app.call<SavedPaper[]>('GET', '/papers')).body;
    expect(await list()).toEqual([
      { arxivId: '2501.00001', version: 2, title: 'Reading Test: A paper to read', authors: expect.any(Array), notes: 0,
        bots: [{ id, name: 'Scout' }, { id: other.id, name: other.name }] },
      { arxivId: '2405.20233', version: 2, title: 'Grokfast: Accelerated Grokking', authors: expect.any(Array), notes: 0,
        bots: [{ id: other.id, name: other.name }] },
    ]);
    await note(app, { passage: 0, start: 0, end: 8, text: '' }, '2405.20233v2');
    await note(app, { passage: 0, start: 0, end: 8, text: '' }, '2405.20233v2');
    expect((await list()).map((paper) => [paper.arxivId, paper.notes])).toEqual([['2405.20233', 2], ['2501.00001', 0]]);
    await app.call('DELETE', `/bots/${other.id}`);
    expect((await list()).map((paper) => [paper.arxivId, paper.bots])).toEqual([['2405.20233', []], ['2501.00001', [{ id, name: 'Scout' }]]]);
  });

  it('downloads the original PDF once and serves it to frames on this site only', async () => {
    const { app } = await ready();
    expect((await fetch(`${app.server.url}/api/papers/${REF}/pdf`)).status).toBe(404);
    expect((await app.call('POST', `/papers/${REF}/pdf`)).status).toBe(204);
    expect((await app.call('POST', `/papers/${REF}/pdf`)).status).toBe(204);
    expect(app.arxiv.requests.filter((url) => url.includes('/pdf/'))).toEqual(['https://arxiv.org/pdf/2501.00001v2']);
    const pdf = await fetch(`${app.server.url}/api/papers/${REF}/pdf`);
    expect(await pdf.text()).toBe('%PDF-1.4 fake');
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(pdf.headers.get('content-security-policy')).toBe("frame-ancestors 'self'");
    const screen = await fetch(app.server.url);
    expect(screen.headers.get('content-security-policy')).toContain("frame-src 'self'");
  });

  it('explains a PDF that is too large or out of reach', async () => {
    const { app } = await ready();
    app.arxiv.offline = true;
    expect((await app.call<{ error: { code: string } }>('POST', `/papers/${REF}/pdf`)).body.error.code).toBe('arxiv_unavailable');
    app.arxiv.offline = false;
    app.arxiv.pdf = new Uint8Array(50 * 1024 * 1024 + 1);
    expect((await app.call<{ error: { code: string } }>('POST', `/papers/${REF}/pdf`)).body.error.code).toBe('pdf_too_large');
    expect((await fetch(`${app.server.url}/api/papers/${REF}/pdf`)).status).toBe(404);
  });

  it('serves the screen at a reader address, which holds dots', async () => {
    const app = await boot();
    // 503 when the screen hasn't been built, as in a fresh checkout. Either way it is the screen, not a missing file.
    expect((await fetch(`${app.server.url}/bots/abc/papers/2501.00001v2`)).status).not.toBe(404);
    expect((await fetch(`${app.server.url}/papers/2501.00001v2`)).status).not.toBe(404);
    expect((await fetch(`${app.server.url}/missing.js`)).status).toBe(404);
  });

  it('saves no PDF for a paper deleted during its download', async () => {
    const app = await boot();
    const other = (await app.call<Bot>('POST', '/bots', newBot)).body;
    await add(app, other.id);
    let release = () => {};
    app.arxiv.hold = new Promise((resolve) => (release = resolve));
    const downloading = app.call('POST', `/papers/${REF}/pdf`);
    await vi.waitFor(() => expect(app.arxiv.requests.at(-1)).toContain('/pdf/'));
    await app.call('DELETE', `/bots/${other.id}`);
    release();
    await downloading;
    expect(existsSync(join(app.dataFolder, 'papers', REF))).toBe(false);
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
