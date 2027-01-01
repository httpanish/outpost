import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { Engine } from '../engine/index.ts';
import { NOTE_LIMITS } from '../shared/reader.ts';
import { COLOURS, LIMITS, SHAPES, type Status } from '../shared/types.ts';
import { RequestError, type Chats } from './chats.ts';
import { FIGURE_POLICY, PDF_POLICY } from './security.ts';
import type { EventHub } from './events.ts';
import type { Reader } from './reader.ts';
import type { StaticFiles } from './static.ts';

const botFields = z.strictObject({
  name: z.string().trim().min(1, 'Give the bot a name.').max(LIMITS.name),
  role: z.string().trim().max(LIMITS.role),
  shape: z.enum(SHAPES),
  colour: z.enum(COLOURS),
  model: z.string().regex(/^[\w.[\]-]{1,100}$/),
  instructions: z.string().trim().max(LIMITS.instructions),
});
const newMessage = z.strictObject({
  id: z.uuid(),
  text: z.string().trim().min(1, 'Write a message first.').max(LIMITS.message),
});

const paperSearch = z.string().trim().min(1, 'Write some words to search for.').max(200, 'Use up to 200 characters.');
const newPaper = z.strictObject({ link: z.string().trim().max(500) });
const noteText = z.string().trim().max(NOTE_LIMITS.text, `Use up to ${NOTE_LIMITS.text} characters.`);
const offset = z.number().int().nonnegative();
const newNote = z.strictObject({ passage: offset, start: offset, end: offset, text: noteText });
const changedNote = z.strictObject({ text: noteText });

export function createApp({ chats, reader, engine, events, files, dataFolder, log }: {
  chats: Chats;
  reader: Reader;
  engine: Engine;
  events: EventHub;
  files: StaticFiles;
  dataFolder: string;
  log: (message: string) => void;
}): Hono {
  const app = new Hono();
  const api = new Hono();

  api.use(bodyLimit({
    maxSize: 1024 * 1024,
    onError: () => { throw new RequestError(413, 'too_large', 'That is too long to send.'); },
  }));
  api.use(async (c, next) => {
    await next();
    c.header('cache-control', 'no-store');
  });

  async function checkModel(model: string | undefined): Promise<void> {
    if (model === undefined) return;
    // If the list can't be loaded, the engine reports a bad model when it is used.
    const models = await engine.models().catch(() => null);
    if (models && !models.some((known) => known.id === model)) {
      throw new RequestError(400, 'invalid', "That model isn't available.");
    }
  }

  api.get('/status', async (c) => {
    const status = await engine.status({ refresh: c.req.query('refresh') === '1' });
    return c.json<Status>({ ...status, dataFolder });
  });
  api.get('/models', async (c) => {
    try {
      return c.json(await engine.models());
    } catch (error) {
      log(`Could not list models: ${String(error)}`);
      throw new RequestError(503, 'models_unavailable', "Couldn't load the list of models. Check Settings.");
    }
  });
  api.get('/characters', async (c) => c.json(await files.placeholders()));
  api.get('/events', () => events.connect());

  api.get('/bots', (c) => c.json(chats.listBots()));
  api.post('/bots', async (c) => {
    const fields = await body(c, botFields);
    await checkModel(fields.model);
    return c.json(chats.createBot(fields), 201);
  });
  api.patch('/bots/:id', async (c) => {
    const changes = await body(c, botFields.partial());
    await checkModel(changes.model);
    return c.json(chats.updateBot(c.req.param('id'), changes));
  });
  api.delete('/bots/:id', async (c) => {
    await chats.deleteBot(c.req.param('id'));
    return c.body(null, 204);
  });
  api.get('/bots/:id/messages', (c) => {
    const before = z.coerce.number().int().positive().optional().safeParse(c.req.query('before'));
    if (!before.success) throw new RequestError(400, 'invalid', 'Bad page position.');
    return c.json(chats.messages(c.req.param('id'), before.data));
  });
  api.post('/bots/:id/messages', async (c) => {
    const { id, text } = await body(c, newMessage);
    return c.json(chats.send(c.req.param('id'), id, text), 202);
  });
  api.post('/bots/:id/messages/:messageId/retry', (c) =>
    c.json(chats.retry(c.req.param('id'), c.req.param('messageId')), 202));
  api.post('/bots/:id/papers', async (c) => {
    const { link } = await body(c, newPaper);
    return c.json(await chats.addPaper(c.req.param('id'), link), 201);
  });
  api.get('/bots/:id/papers/search', async (c) => {
    const query = paperSearch.safeParse(c.req.query('query') ?? '');
    if (!query.success) throw new RequestError(400, 'invalid', query.error.issues[0]!.message);
    return c.json(await chats.searchForUser(c.req.param('id'), query.data, c.req.raw.signal));
  });
  api.post('/bots/:id/stop', (c) => {
    chats.stop(c.req.param('id'));
    return c.body(null, 204);
  });
  api.post('/bots/:id/start-fresh', async (c) => {
    await chats.startFresh(c.req.param('id'));
    return c.body(null, 204);
  });

  // A paper is named by its arXiv number and version, such as 2405.20233v2. Older numbers hold an encoded slash.
  api.get('/papers', (c) => c.json(reader.saved()));
  api.get('/papers/:paper/reader', async (c) => c.json(await reader.page(c.req.param('paper'))));
  api.get('/papers/:paper/notes', async (c) => c.json(await reader.notes(c.req.param('paper'))));
  api.post('/papers/:paper/notes', async (c) => c.json(await reader.addNote(c.req.param('paper'), await body(c, newNote)), 201));
  api.patch('/notes/:id', async (c) => c.json(reader.updateNote(c.req.param('id'), (await body(c, changedNote)).text)));
  api.delete('/notes/:id', (c) => {
    reader.deleteNote(c.req.param('id'));
    return c.body(null, 204);
  });
  api.post('/papers/:paper/pdf', async (c) => {
    await reader.preparePdf(c.req.param('paper'));
    return c.body(null, 204);
  });
  api.get('/papers/:paper/pdf', async (c) => {
    const paper = c.req.param('paper');
    const bytes = await reader.pdf(paper);
    return new Response(new Uint8Array(bytes), {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `inline; filename="${paper.replace('/', '_')}.pdf"`,
        // The browser's PDF viewer runs its own scripts, so the page's policy would stop it.
        'content-security-policy': PDF_POLICY,
        'cache-control': 'no-store',
      },
    });
  });
  api.get('/papers/:paper/figures/:index', async (c) => {
    const index = z.coerce.number().int().nonnegative().safeParse(c.req.param('index'));
    if (!index.success) throw new RequestError(404, 'not_found', 'That figure is not available.');
    const { bytes, type } = await reader.figure(c.req.param('paper'), index.data);
    return new Response(new Uint8Array(bytes), {
      headers: { 'content-type': type, 'content-security-policy': FIGURE_POLICY, 'cache-control': 'private, max-age=86400' },
    });
  });

  app.route('/api', api);
  app.all('/api/*', () => { throw new RequestError(404, 'not_found', 'No such request.'); });
  app.get('*', (c) => files.serve(new URL(c.req.url).pathname));

  app.onError((error, c) => {
    if (error instanceof RequestError) {
      return c.json({ error: { code: error.code, message: error.message } }, error.status);
    }
    log(`Request failed: ${error.stack ?? String(error)}`);
    return c.json({ error: { code: 'internal', message: 'Something went wrong in Outpost.' } }, 500);
  });
  return app;
}

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) {
    throw new RequestError(415, 'not_json', 'Send JSON.');
  }
  const value: unknown = await c.req.json().catch((error) => {
    if (error instanceof RequestError) throw error;
    return undefined;
  });
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  const field = issue.path.join('.');
  throw new RequestError(400, 'invalid', field ? `${field}: ${issue.message}` : issue.message);
}
