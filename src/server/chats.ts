import { HISTORY_MESSAGES, LibraryProblem, PAPERS_PER_REPLY, type Engine, type Turn } from '../engine/index.ts';
import {
  applyChange, messageText, paperId,
  type Bot, type BotFields, type Message, type MessagePage, type Paper, type Part, type PartChange, type ServerEvent,
} from '../shared/types.ts';
import { findLinks, findPaperNumber, PaperProblem, type Arxiv, type PaperLink } from './arxiv.ts';
import type { Conversation, Database, StoredBot } from './db.ts';

const SAVE_EVERY_MS = 1_000;
const PAGE_SIZE = 50;
const PAPERS_PER_MESSAGE = 5;

export class RequestError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 413 | 415 | 503, readonly code: string, message: string) {
    super(message);
  }
}

type PaperText = Omit<Paper, 'abstractOnly'>;

interface LiveReply {
  conversationId: string;
  message: Message;
  saveTimer: NodeJS.Timeout | undefined;
  /** Aborted by Stop, for work that happens before the engine takes over. */
  stopping: AbortController;
  /** Papers the bot has tried to add in this reply. */
  papersTried: number;
  finished: Promise<void>;
}

/** Owns bots and their replies. Replies continue whether or not a tab is open. */
export class Chats {
  /** Replies in progress, by bot. */
  private live = new Map<string, LiveReply>();
  /** Bots being deleted or started fresh, which must not begin a reply. */
  private changing = new Set<string>();
  private shutdown = new AbortController();

  constructor(
    private db: Database,
    private engine: Engine,
    private arxiv: Arxiv,
    private emit: (event: ServerEvent) => void,
    private log: (message: string) => void,
  ) {}

  listBots(): Bot[] {
    return this.db.listBots().map((bot) => this.withReplying(bot));
  }

  createBot(fields: BotFields): Bot {
    const bot = this.withReplying(this.db.createBot(fields));
    this.emit({ type: 'bot', bot });
    return bot;
  }

  /** The engine notices changed instructions at the next message. */
  updateBot(id: string, changes: Partial<BotFields>): Bot {
    this.db.updateBot({ ...this.bot(id), ...changes });
    return this.announce(id);
  }

  async deleteBot(id: string): Promise<void> {
    await this.whileQuiet(id, async () => {
      for (const { sessionId } of this.db.conversations(id)) {
        if (!sessionId) continue;
        await this.engine.deleteSession(sessionId).catch((error) => {
          this.log(`Could not delete Claude Code's copy of a chat: ${String(error)}`);
          // Deleting the bot now would lose track of the copy, so keep it and let the user try again.
          throw new RequestError(503, 'delete_failed', "Couldn't delete Claude Code's copy of this chat. Try again.");
        });
      }
      this.db.deleteBot(id);
      this.emit({ type: 'bot-deleted', botId: id });
    });
  }

  async startFresh(id: string): Promise<void> {
    await this.whileQuiet(id, async () => {
      this.db.startFresh(id);
      this.emit({ type: 'chat-reset', botId: id });
      this.announce(id);
    });
  }

  messages(botId: string, before?: number): MessagePage {
    this.bot(botId);
    const page = this.db.messages(this.db.activeConversation(botId).id, PAGE_SIZE, before);
    const live = this.live.get(botId)?.message;
    // The database can be up to a second behind a reply in progress.
    return live
      ? { ...page, messages: page.messages.map((message) => (message.id === live.id ? live : message)) }
      : page;
  }

  send(botId: string, messageId: string, text: string): { user: Message; bot: Message } {
    const bot = this.bot(botId);
    const existing = this.db.findExchange(messageId);
    if (existing) {
      if (existing.botId !== botId) throw new RequestError(409, 'duplicate', 'That message was already sent.');
      const live = this.live.get(botId)?.message;
      return { user: existing.user, bot: live?.id === existing.bot.id ? live : existing.bot };
    }
    this.checkFree(bot);
    const conversation = this.db.activeConversation(botId);
    if (this.newLinks(conversation.id, text).length > PAPERS_PER_MESSAGE) {
      throw new RequestError(400, 'too_many_papers', `Add up to ${PAPERS_PER_MESSAGE} papers at a time.`);
    }
    const exchange = this.db.addExchange(conversation.id, messageId, text);
    this.emit({ type: 'message', botId, message: exchange.user });
    this.begin(bot, conversation, exchange.user, exchange.bot);
    return exchange;
  }

  /** Answers the last message again, replacing a reply that failed or was cut off. */
  retry(botId: string, replyId: string): Message {
    const bot = this.bot(botId);
    this.checkFree(bot);
    const conversation = this.db.activeConversation(botId);
    const last = this.db.lastReply(conversation.id);
    if (last?.id !== replyId || (last.status !== 'failed' && last.status !== 'interrupted')) {
      throw new RequestError(409, 'cannot_retry', "That reply can't be tried again.");
    }
    // Papers the bot added are still in the chat, so their cards stay.
    const parts = last.parts.filter((part) => part.type === 'paper');
    const reply: Message = { ...last, parts, status: 'streaming', error: null, revision: last.revision + 1 };
    this.db.saveMessage(reply);
    this.begin(bot, conversation, this.db.questionFor(conversation.id, reply), reply);
    return reply;
  }

  /** Adds a paper to the chat without asking the bot anything. */
  async addPaper(botId: string, text: string): Promise<Message> {
    this.bot(botId);
    const [link, ...others] = findLinks(text);
    if (!link || others.length) {
      throw new RequestError(400, 'bad_link', "That isn't an arXiv link. Use one like https://arxiv.org/abs/2405.20233.");
    }
    const conversation = this.db.activeConversation(botId);
    const alreadyAdded = () => new RequestError(409, 'already_added', 'That paper is already in this chat.');
    if (this.isAdded(conversation.id, link)) throw alreadyAdded();
    let paper: PaperText;
    try {
      paper = await this.fetchPaper(link, this.shutdown.signal);
    } catch (error) {
      if (!(error instanceof PaperProblem)) throw error;
      this.logCause(error);
      throw new RequestError(error.error.code === 'paper_not_found' ? 404 : 503, error.error.code, error.message);
    }
    // The chat may have been started fresh or deleted during the download.
    if (!this.db.getBot(botId) || this.db.activeConversation(botId).id !== conversation.id || this.changing.has(botId)) {
      throw new RequestError(409, 'chat_changed', 'This chat was cleared before the paper arrived. Add it again.');
    }
    if (this.isAdded(conversation.id, { id: paper.arxivId, version: paper.version })) throw alreadyAdded();
    const message = this.db.addPaperMessage(conversation.id, paperPart(this.db.addPaperTo(conversation.id, paper)));
    this.emit({ type: 'message', botId, message });
    this.announce(botId);
    return message;
  }

  /** Adds a paper the bot asked for, and shows it in the reply in progress. */
  async addFoundPaper(conversationId: string, text: string): Promise<Paper> {
    const link = findPaperNumber(text);
    if (!link) throw new LibraryProblem(`"${text}" isn't an arXiv number. Use one like 2405.20233.`);
    const added = this.findAdded(conversationId, link);
    if (added) return added;
    const [botId, live] = [...this.live].find(([, reply]) => reply.conversationId === conversationId) ?? [];
    const over = () => new LibraryProblem('You are no longer replying in this chat.');
    if (!botId || !live) throw over();
    if (live.papersTried >= PAPERS_PER_REPLY) {
      throw new LibraryProblem(`You can add up to ${PAPERS_PER_REPLY} papers in a reply. Answer with what you have, or offer to continue.`);
    }
    live.papersTried++;
    const fetched = await this.fetchPaper(link, live.stopping.signal).catch((error) => {
      if (!(error instanceof PaperProblem)) throw error;
      this.logCause(error);
      throw new LibraryProblem(error.error.code === 'paper_not_found'
        ? 'arXiv has no paper with that number or version.'
        : "Outpost can't get papers from arXiv right now. Tell the user, and answer without it.");
    });
    if (this.live.get(botId) !== live || live.stopping.signal.aborted) throw over();
    const paper = this.db.addPaperTo(conversationId, fetched);
    this.change(botId, live, { type: 'part', part: paperPart(paper) });
    return paper;
  }

  /** Returns at once; the reply's end arrives as an event. */
  stop(botId: string): void {
    this.bot(botId);
    const live = this.live.get(botId);
    if (!live) return;
    live.stopping.abort();
    this.engine.stop(this.db.activeConversation(botId).id).catch((error) => this.log(`Stop failed: ${String(error)}`));
  }

  async close(): Promise<void> {
    this.shutdown.abort();
    for (const [botId, live] of this.live) {
      this.finish(botId, live, 'interrupted', null);
      live.stopping.abort();
    }
    await this.engine.shutdown();
  }

  private checkFree(bot: StoredBot): void {
    if (this.shutdown.signal.aborted) throw new RequestError(503, 'closing', 'Outpost is closing.');
    if (this.live.has(bot.id) || this.changing.has(bot.id)) {
      throw new RequestError(409, 'busy', `${bot.name} is still replying.`);
    }
  }

  private begin(bot: StoredBot, conversation: Conversation, question: Message, reply: Message): void {
    const live: LiveReply = {
      conversationId: conversation.id, message: reply, saveTimer: undefined,
      stopping: new AbortController(), papersTried: 0, finished: Promise.resolve(),
    };
    this.live.set(bot.id, live);
    this.emit({ type: 'message', botId: bot.id, message: reply });
    this.announce(bot.id);
    live.finished = this.reply(bot, conversation, live, question);
  }

  private async reply(bot: StoredBot, conversation: Conversation, live: LiveReply, question: Message): Promise<void> {
    const text = messageText(question.parts);
    const history: Turn['history'] = this.db.messages(conversation.id, HISTORY_MESSAGES, question.seq).messages
      .map((message) => ({ from: message.sender, text: messageText(message.parts) }))
      .filter((message) => message.text);
    try {
      await this.addLinkedPapers(bot.id, conversation.id, live, question);
      if (live.stopping.signal.aborted) return this.finish(bot.id, live, 'stopped', null);
      if (this.live.get(bot.id) !== live) return; // Closed while fetching.
      const events = this.engine.send({
        chatId: conversation.id,
        sessionId: conversation.sessionId,
        text,
        model: bot.model,
        bot: { name: bot.name, role: bot.role, instructions: bot.instructions },
        history,
      });
      for await (const event of events) {
        if (this.live.get(bot.id) !== live) return; // Closed while replying.
        if (event.type === 'session') {
          this.useSession(conversation, event.sessionId);
        } else if (event.type === 'end') {
          this.finish(bot.id, live, event.outcome, event.error ?? null);
        } else {
          this.change(bot.id, live, event);
        }
      }
    } catch (error) {
      if (live.stopping.signal.aborted) return this.finish(bot.id, live, 'stopped', null);
      if (error instanceof PaperProblem) {
        this.logCause(error);
        return this.finish(bot.id, live, 'failed', error.error);
      }
      this.log(`Reply failed: ${String(error)}`);
      this.finish(bot.id, live, 'failed', {
        code: 'unknown', message: 'Something went wrong in Outpost. Try again.',
      });
    }
  }

  private change(botId: string, live: LiveReply, change: PartChange): void {
    if (this.live.get(botId) !== live) return;
    const revision = live.message.revision + 1;
    live.message = { ...live.message, revision, parts: applyChange(live.message.parts, change) };
    this.emit({ type: 'message-change', botId, messageId: live.message.id, revision, change });
    live.saveTimer ??= setTimeout(() => {
      live.saveTimer = undefined;
      this.db.saveMessage(live.message);
    }, SAVE_EVERY_MS);
  }

  /** Gets the papers linked in a message, and shows each one under it. */
  private async addLinkedPapers(botId: string, conversationId: string, live: LiveReply, question: Message): Promise<void> {
    const links = this.newLinks(conversationId, messageText(question.parts));
    if (!links.length) return;
    const activity: Extract<Part, { type: 'activity' }> = {
      id: 'papers', type: 'activity', state: 'running',
      label: links.length > 1 ? 'Getting the papers from arXiv' : 'Getting the paper from arXiv',
    };
    this.change(botId, live, { type: 'part', part: activity });
    let shown = question;
    for (const link of links) {
      const fetched = await this.fetchPaper(link, live.stopping.signal);
      if (this.live.get(botId) !== live) return;
      // Saved one by one, so trying again gets only the papers still missing.
      const paper = this.db.addPaperTo(conversationId, fetched);
      shown = { ...shown, revision: shown.revision + 1, parts: applyChange(shown.parts, { type: 'part', part: paperPart(paper) }) };
      this.db.saveMessage(shown);
      this.emit({ type: 'message', botId, message: shown });
    }
    this.change(botId, live, { type: 'part', part: { ...activity, state: 'done' } });
  }

  private newLinks(conversationId: string, text: string): PaperLink[] {
    return findLinks(text).filter((link) => !this.isAdded(conversationId, link));
  }

  /** A link without a version matches any version already in the chat. */
  private findAdded(conversationId: string, link: PaperLink): Paper | undefined {
    return this.db.papersIn(conversationId).find((paper) =>
      paper.arxivId === link.id && (link.version === null || link.version === paper.version));
  }

  private isAdded(conversationId: string, link: PaperLink): boolean {
    return this.findAdded(conversationId, link) !== undefined;
  }

  /** Leaves saving to the caller, because the chat may be gone by the time the paper arrives. */
  private async fetchPaper(link: PaperLink, signal: AbortSignal): Promise<PaperText> {
    const saved = link.version === null ? null : this.db.findPaper(link.id, link.version);
    if (saved) return saved;
    const metadata = await this.arxiv.describe(link, signal);
    return (
      this.db.findPaper(metadata.arxivId, metadata.version) ??
      { ...metadata, sections: await this.arxiv.sections(metadata, signal) }
    );
  }

  private logCause({ cause }: PaperProblem): void {
    if (cause) this.log(`Could not reach arXiv: ${String(cause)}`);
  }

  /** If the chat has moved to a new session, the old copy would otherwise never be deleted. */
  private useSession(conversation: Conversation, sessionId: string): void {
    const old = conversation.sessionId;
    if (old === sessionId) return;
    this.db.setSession(conversation.id, sessionId);
    conversation.sessionId = sessionId;
    if (!old) return;
    this.engine.deleteSession(old).catch((error) => this.log(`Could not delete an old session: ${String(error)}`));
  }

  private finish(botId: string, live: LiveReply, status: Message['status'], error: Message['error']): void {
    if (this.live.get(botId) !== live) return;
    clearTimeout(live.saveTimer);
    this.live.delete(botId);
    live.message = { ...live.message, status, error, revision: live.message.revision + 1 };
    this.db.saveMessage(live.message);
    this.emit({ type: 'message', botId, message: live.message });
    this.announce(botId);
  }

  /** Stops any reply, frees the process and blocks new messages while `work` runs. */
  private async whileQuiet(botId: string, work: () => Promise<void>): Promise<void> {
    const { name } = this.bot(botId);
    if (this.changing.has(botId)) throw new RequestError(409, 'busy', `${name} is busy. Try again in a moment.`);
    this.changing.add(botId);
    try {
      const chatId = this.db.activeConversation(botId).id;
      this.live.get(botId)?.stopping.abort();
      await this.engine.stop(chatId);
      await this.live.get(botId)?.finished;
      await this.engine.close(chatId);
      await work();
    } finally {
      this.changing.delete(botId);
    }
  }

  private announce(botId: string): Bot {
    const bot = this.withReplying(this.bot(botId));
    this.emit({ type: 'bot', bot });
    return bot;
  }

  private bot(id: string): StoredBot {
    const bot = this.db.getBot(id);
    if (!bot) throw new RequestError(404, 'not_found', "That bot doesn't exist.");
    return bot;
  }

  private withReplying(bot: StoredBot): Bot {
    return { ...bot, replying: this.live.has(bot.id) };
  }
}

function paperPart(paper: Paper): Part {
  const { arxivId, version, title, authors, abstractOnly } = paper;
  return { id: `paper-${paperId(paper)}`, type: 'paper', paper: { arxivId, version, title, authors, abstractOnly } };
}
