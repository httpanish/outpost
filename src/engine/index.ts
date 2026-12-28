import { mkdir } from 'node:fs/promises';
import {
  deleteSession as sdkDeleteSession,
  query as sdkQuery,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { paperId, type EngineStatus, type Model, type Paper } from '../shared/types.ts';
import { engineError } from './errors.ts';
import { sessionOptions, systemPrompt, type Persona } from './options.ts';
import { LibraryProblem, paperServer, warning, type Library, type NotesOnPaper } from './paper-tools.ts';
import { Queue } from './queue.ts';
import { checkSetup, findClaude } from './setup.ts';
import { Translator, type EngineEvent } from './translate.ts';

export { LibraryProblem, PAPERS_PER_REPLY, SEARCHES_PER_REPLY, type Library, type NotesOnPaper } from './paper-tools.ts';
export type { EngineEvent } from './translate.ts';

export interface Turn {
  chatId: string;
  /** Set to continue an earlier session. */
  sessionId: string | null;
  text: string;
  model: string;
  bot: Persona;
  /** Used only when the earlier session cannot be continued. */
  history: { from: 'user' | 'bot'; text: string }[];
}

export interface Engine {
  /** Ends with exactly one `end` event. Throws only if the chat is already replying. */
  send(turn: Turn): AsyncIterable<EngineEvent>;
  /** Resolves once the reply has ended. */
  stop(chatId: string): Promise<void>;
  /** Frees the chat's process. The chat can still be continued. */
  close(chatId: string): Promise<void>;
  /** Permanently deletes Claude Code's saved copy of a session. */
  deleteSession(sessionId: string): Promise<void>;
  status(options?: { refresh?: boolean }): Promise<EngineStatus>;
  models(): Promise<Model[]>;
  shutdown(): Promise<void>;
}

export interface EngineSettings {
  /** An empty folder for Claude Code to run in. */
  workspace: string;
  library?: Library;
  env?: NodeJS.ProcessEnv;
  query?: typeof sdkQuery;
  idleMs?: number;
  stopTimeoutMs?: number;
  log?: (message: string) => void;
}

/** How many earlier messages are worth passing in `Turn.history`. */
export const HISTORY_MESSAGES = 20;
const HISTORY_CHARACTERS = 30_000;

/** One running Claude Code process. */
interface Process {
  query: Query;
  input: Queue<SDKUserMessage>;
  messages: AsyncIterator<SDKMessage>;
  model: string;
  persona: string;
}

interface Chat {
  process: Process | null;
  idleTimer: NodeJS.Timeout | undefined;
  /** Present while replying. */
  reply: { stopRequested: boolean; finished: Promise<void> } | null;
}

const NO_LIBRARY: Library = {
  papers: () => [],
  add: async () => { throw new LibraryProblem('Papers are not available.'); },
  search: async () => { throw new LibraryProblem('Paper search is not available.'); },
  notes: () => [],
};

export function createEngine(settings: EngineSettings): Engine {
  const {
    workspace,
    library = NO_LIBRARY,
    env = process.env,
    query = sdkQuery,
    idleMs = 10 * 60_000,
    stopTimeoutMs = 5_000,
    log = console.error,
  } = settings;
  const chats = new Map<string, Chat>();
  let cachedStatus: Promise<EngineStatus> | null = null;
  let cachedModels: Promise<Model[]> | null = null;

  async function open({ chatId, model, prompt, persona, resume }: {
    chatId: string;
    model: string;
    prompt: string;
    persona: string;
    resume: string | null;
  }): Promise<Process> {
    const executable = await findClaude(env);
    if (!executable) throw new NotInstalled();
    await mkdir(workspace, { recursive: true });
    const input = new Queue<SDKUserMessage>();
    const running = query({
      prompt: input,
      options: sessionOptions({
        executable, workspace, env, model, prompt, resume,
        mcpServers: paperServer(library, chatId),
      }),
    });
    return { query: running, input, messages: running[Symbol.asyncIterator](), model, persona };
  }

  function closeProcess(chat: Chat): void {
    clearTimeout(chat.idleTimer);
    const running = chat.process;
    chat.process = null;
    if (running) end(running);
  }

  /** Ways to continue a chat, best first. */
  function* attempts(chat: Chat, turn: Turn, persona: string) {
    const session = { chatId: turn.chatId, model: turn.model, prompt: systemPrompt(turn.bot), persona };
    const reusable = chat.process?.persona === persona;
    if (!reusable) closeProcess(chat);
    const text = turn.text + papersNote(library.papers(turn.chatId), library.notes(turn.chatId));
    if (reusable) yield { open: null, text };
    if (turn.sessionId) {
      yield { open: () => open({ ...session, resume: turn.sessionId }), text };
    }
    yield { open: () => open({ ...session, resume: null }), text: withHistory({ ...turn, text }) };
  }

  async function reply(chat: Chat, turn: Turn, state: { stopRequested: boolean }, emit: (event: EngineEvent) => void) {
    const papers = () => library.papers(turn.chatId);
    const notes = () => library.notes(turn.chatId);
    let translator = new Translator(emit, papers, notes);
    try {
      for (const attempt of attempts(chat, turn, JSON.stringify(turn.bot))) {
        translator = new Translator(emit, papers, notes);
        try {
          if (attempt.open) {
            closeProcess(chat);
            chat.process = await attempt.open();
          }
          const active = chat.process;
          if (active && active.model !== turn.model) {
            await active.query.setModel(turn.model);
            active.model = turn.model;
          }
          if (state.stopRequested || !active) return translator.end('stopped');
          active.input.push({
            type: 'user',
            message: { role: 'user', content: attempt.text },
            parent_tool_use_id: null,
          });
          const ended = await pump(active, translator, state);
          if (ended) {
            if (translator.gaveUpWaiting) closeProcess(chat);
            return;
          }
          log('Claude Code closed before finishing the reply.');
        } catch (error) {
          if (error instanceof NotInstalled) throw error;
          if (!state.stopRequested) log(`Claude Code failed: ${String(error)}`);
        }
        closeProcess(chat);
        if (state.stopRequested) return translator.end('stopped');
        // Once Claude has started answering, trying again could repeat work.
        if (translator.started) break;
      }
      translator.end('failed');
    } catch (error) {
      if (error instanceof NotInstalled) emit({ type: 'end', outcome: 'failed', error: engineError('not_installed') });
      else throw error;
    }
  }

  /** Returns false if the process ended, or refused the session, without a proper result. */
  async function pump(active: Process, translator: Translator, state: { stopRequested: boolean }): Promise<boolean> {
    for (;;) {
      const next = await active.messages.next();
      if (next.done) return false;
      const message = next.value;
      if (message.type === 'result' && !translator.started && !state.stopRequested) {
        log(`Claude Code refused the session: ${'errors' in message ? message.errors.join('; ') : message.subtype}`);
        return false;
      }
      if (message.type === 'result' && message.is_error && !state.stopRequested) {
        log(`Reply failed: ${'result' in message ? message.result : message.errors.join('; ')}`);
      }
      if (translator.handle(message, state.stopRequested)) return true;
    }
  }

  function send(turn: Turn): AsyncIterable<EngineEvent> {
    const chat = chats.get(turn.chatId) ?? { process: null, idleTimer: undefined, reply: null };
    if (chat.reply) throw new Error('This chat is already replying.');
    chats.set(turn.chatId, chat);
    clearTimeout(chat.idleTimer);

    const events = new Queue<EngineEvent>();
    const state = { stopRequested: false, finished: Promise.resolve() };
    chat.reply = state;
    state.finished = reply(chat, turn, state, (event) => events.push(event))
      .catch((error) => {
        log(`Reply failed: ${String(error)}`);
        closeProcess(chat);
        events.push({ type: 'end', outcome: 'failed', error: engineError('unknown') });
      })
      .finally(() => {
        chat.reply = null;
        if (chat.process) {
          chat.idleTimer = setTimeout(() => closeProcess(chat), idleMs);
          chat.idleTimer.unref();
        }
        events.close();
      });
    return events;
  }

  async function stop(chatId: string): Promise<void> {
    const chat = chats.get(chatId);
    const current = chat?.reply;
    if (!chat || !current) return;
    if (!current.stopRequested) {
      current.stopRequested = true;
      chat.process?.query.interrupt().catch((error) => log(`Stop failed: ${String(error)}`));
    }
    const timer = setTimeout(() => closeProcess(chat), stopTimeoutMs);
    await current.finished;
    clearTimeout(timer);
  }

  async function close(chatId: string): Promise<void> {
    const chat = chats.get(chatId);
    if (!chat) return;
    if (chat.reply) chat.reply.stopRequested = true;
    closeProcess(chat);
    await chat.reply?.finished;
    closeProcess(chat);
    chats.delete(chatId);
  }

  async function loadModels(): Promise<Model[]> {
    const probe = await open({ chatId: '', model: 'sonnet', prompt: 'Unused.', persona: '', resume: null });
    try {
      const models = await withTimeout(probe.query.supportedModels(), 20_000);
      // Exact versions are listed too, such as `claude-opus-5`. The short names follow the latest.
      return models
        .filter((model) => model.value !== 'default' && !model.value.startsWith('claude-'))
        .map((model) => ({ id: model.value, name: model.displayName }));
    } finally {
      end(probe);
    }
  }

  return {
    send,
    stop,
    close,
    async deleteSession(sessionId) {
      await sdkDeleteSession(sessionId, { dir: workspace }).catch((error: { code?: string }) => {
        if (error.code !== 'SESSION_NOT_FOUND') throw error; // Already gone is fine.
      });
    },
    status({ refresh = false } = {}) {
      if (refresh) cachedModels = null;
      if (refresh || !cachedStatus) cachedStatus = checkSetup(env);
      return cachedStatus;
    },
    models() {
      cachedModels ??= loadModels().catch((error) => {
        cachedModels = null;
        throw error;
      });
      return cachedModels;
    },
    async shutdown() {
      await Promise.all([...chats.keys()].map(close));
    },
  };
}

function end(running: Process): void {
  running.input.close();
  running.query.close();
}

class NotInstalled extends Error {}

/** Papers can be added at any time, so each message says which ones the bot can read. */
function papersNote(papers: Paper[], notes: NotesOnPaper[]): string {
  if (!papers.length) return '';
  const count = (paper: Paper) => notes.find((one) => paperId(one.paper) === paperId(paper))?.notes.length ?? 0;
  const listed = papers.map((paper) => {
    const noted = count(paper) ? ` (${count(paper)} ${count(paper) === 1 ? 'note' : 'notes'})` : '';
    return `${paperId(paper)} "${paper.title}"${warning(paper) && ` (${warning(paper)})`}${noted}`;
  });
  return `\n\n[Added by Outpost. Papers in this chat: ${listed.join('; ')}]`;
}

function withHistory(turn: Turn): string {
  const lines: string[] = [];
  let room = HISTORY_CHARACTERS;
  for (const message of turn.history.slice(-HISTORY_MESSAGES).reverse()) {
    const line = `${message.from === 'user' ? 'User' : turn.bot.name}: ${message.text}`;
    lines.unshift(line.length > room ? `${line.slice(0, room)}…` : line);
    room -= line.length;
    if (room <= 0) break;
  }
  if (!lines.length) return turn.text;
  return `Earlier in this conversation:\n\n${lines.join('\n\n')}\n\nThe user's new message:\n\n${turn.text}`;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Claude Code did not answer in time.')), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
