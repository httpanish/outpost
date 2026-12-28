import { HISTORY_MESSAGES, type Engine, type Turn } from '../engine/index.ts';
import {
  applyChange, messageText,
  type Bot, type BotFields, type Message, type MessagePage, type ServerEvent,
} from '../shared/types.ts';
import type { Conversation, Database, StoredBot } from './db.ts';

const SAVE_EVERY_MS = 1_000;
const PAGE_SIZE = 50;

export class RequestError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 413 | 415 | 503, readonly code: string, message: string) {
    super(message);
  }
}

interface LiveReply {
  message: Message;
  saveTimer: NodeJS.Timeout | undefined;
  finished: Promise<void>;
}

/** Owns bots and their replies. Replies continue whether or not a tab is open. */
export class Chats {
  /** Replies in progress, by bot. */
  private live = new Map<string, LiveReply>();
  /** Bots being deleted or started fresh, which must not begin a reply. */
  private changing = new Set<string>();
  private closing = false;

  constructor(
    private db: Database,
    private engine: Engine,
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
    const reply: Message = { ...last, parts: [], status: 'streaming', error: null, revision: last.revision + 1 };
    this.db.saveMessage(reply);
    this.begin(bot, conversation, this.db.questionFor(conversation.id, reply), reply);
    return reply;
  }

  /** Returns at once; the reply's end arrives as an event. */
  stop(botId: string): void {
    this.bot(botId);
    if (!this.live.has(botId)) return;
    this.engine.stop(this.db.activeConversation(botId).id).catch((error) => this.log(`Stop failed: ${String(error)}`));
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const [botId, live] of this.live) this.finish(botId, live, 'interrupted', null);
    await this.engine.shutdown();
  }

  private checkFree(bot: StoredBot): void {
    if (this.closing) throw new RequestError(503, 'closing', 'Outpost is closing.');
    if (this.live.has(bot.id) || this.changing.has(bot.id)) {
      throw new RequestError(409, 'busy', `${bot.name} is still replying.`);
    }
  }

  private begin(bot: StoredBot, conversation: Conversation, question: Message, reply: Message): void {
    const live: LiveReply = { message: reply, saveTimer: undefined, finished: Promise.resolve() };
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
          const revision = live.message.revision + 1;
          live.message = { ...live.message, revision, parts: applyChange(live.message.parts, event) };
          this.emit({ type: 'message-change', botId: bot.id, messageId: live.message.id, revision, change: event });
          live.saveTimer ??= setTimeout(() => {
            live.saveTimer = undefined;
            this.db.saveMessage(live.message);
          }, SAVE_EVERY_MS);
        }
      }
    } catch (error) {
      this.log(`Reply failed: ${String(error)}`);
      this.finish(bot.id, live, 'failed', {
        code: 'unknown', message: 'Something went wrong in Outpost. Try again.',
      });
    }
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
