// The only file that knows about SQLite. Node still marks its SQLite module experimental.
import { randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Bot, BotFields, Message, MessagePage, Paper, PaperStatus, Part } from '../shared/types.ts';
import { messageText } from '../shared/types.ts';

/** Each entry moves the database forward one version. Never edit one that has shipped. */
const MIGRATIONS = [
  `
  CREATE TABLE bots (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    shape TEXT NOT NULL,
    colour TEXT NOT NULL,
    model TEXT NOT NULL,
    instructions TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    claude_session_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('active', 'archived')),
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX one_active_chat ON conversations(bot_id) WHERE state = 'active';
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK (sender IN ('user', 'bot')),
    parts TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('streaming', 'complete', 'stopped', 'interrupted', 'failed')),
    error TEXT,
    revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX messages_by_chat ON messages(conversation_id, seq);
  `,
  `
  CREATE TABLE papers (
    id TEXT PRIMARY KEY,
    arxiv_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    authors TEXT NOT NULL,
    abstract TEXT NOT NULL,
    sections TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (arxiv_id, version)
  );
  CREATE TABLE conversation_papers (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    paper_id TEXT NOT NULL REFERENCES papers(id),
    added_at INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, paper_id)
  );
  `,
  `
  CREATE TABLE paper_statuses (
    arxiv_id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('retracted', 'withdrawn', 'retraction_notice', 'none', 'unknown')),
    details_url TEXT,
    checked_at INTEGER NOT NULL
  );
  `,
];

export interface Conversation {
  id: string;
  sessionId: string | null;
}
export type StoredBot = Omit<Bot, 'replying'>;
type Row = Record<string, unknown>;

const PAPERS = `SELECT papers.*, paper_statuses.status AS notice
  FROM papers LEFT JOIN paper_statuses ON paper_statuses.arxiv_id = papers.arxiv_id`;

export class Database {
  /** True the first time a data folder is used. */
  isNew = false;
  private db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  // Bots

  listBots(): StoredBot[] {
    return this.all('SELECT * FROM bots ORDER BY created_at').map((row) => this.toBot(row));
  }

  getBot(id: string): StoredBot | null {
    const row = this.get('SELECT * FROM bots WHERE id = ?', id);
    return row ? this.toBot(row) : null;
  }

  createBot(fields: BotFields): StoredBot {
    const id = randomUUID();
    this.transaction(() => {
      this.run(
        'INSERT INTO bots (id, name, role, shape, colour, model, instructions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, fields.name, fields.role, fields.shape, fields.colour, fields.model, fields.instructions, Date.now(),
      );
      this.createConversation(id);
    });
    return this.getBot(id)!;
  }

  updateBot(bot: BotFields & { id: string }): void {
    this.run(
      'UPDATE bots SET name = ?, role = ?, shape = ?, colour = ?, model = ?, instructions = ? WHERE id = ?',
      bot.name, bot.role, bot.shape, bot.colour, bot.model, bot.instructions, bot.id,
    );
  }

  deleteBot(id: string): void {
    this.transaction(() => {
      this.run('DELETE FROM bots WHERE id = ?', id);
      this.run('DELETE FROM papers WHERE id NOT IN (SELECT paper_id FROM conversation_papers)');
      this.run('DELETE FROM paper_statuses WHERE arxiv_id NOT IN (SELECT arxiv_id FROM papers)');
    });
  }

  // Conversations

  activeConversation(botId: string): Conversation {
    return toConversation(this.get("SELECT * FROM conversations WHERE bot_id = ? AND state = 'active'", botId)!);
  }

  conversations(botId: string): Conversation[] {
    return this.all('SELECT * FROM conversations WHERE bot_id = ? ORDER BY created_at, rowid', botId).map(toConversation);
  }

  startFresh(botId: string): void {
    this.transaction(() => {
      this.run("UPDATE conversations SET state = 'archived' WHERE bot_id = ? AND state = 'active'", botId);
      this.createConversation(botId);
    });
  }

  setSession(conversationId: string, sessionId: string): void {
    this.run('UPDATE conversations SET claude_session_id = ? WHERE id = ?', sessionId, conversationId);
  }

  // Messages

  /** Saves the user's message and the empty reply together. */
  addExchange(conversationId: string, userMessageId: string, text: string): { user: Message; bot: Message } {
    const botMessageId = randomUUID();
    this.transaction(() => {
      this.addMessage(conversationId, userMessageId, 'user', [{ id: 'text', type: 'text', text }], 'complete');
      this.addMessage(conversationId, botMessageId, 'bot', [], 'streaming');
    });
    return { user: this.getMessage(userMessageId)!, bot: this.getMessage(botMessageId)! };
  }

  /** The exchange a user message started, or null if the ID is new. */
  findExchange(userMessageId: string): { botId: string; user: Message; bot: Message } | null {
    const row = this.get(
      `SELECT reply.id AS reply_id, conversations.bot_id FROM messages AS sent
       JOIN messages AS reply ON reply.conversation_id = sent.conversation_id AND reply.seq > sent.seq
       JOIN conversations ON conversations.id = sent.conversation_id
       WHERE sent.id = ? ORDER BY reply.seq LIMIT 1`,
      userMessageId,
    );
    if (!row) return null;
    return {
      botId: row.bot_id as string,
      user: this.getMessage(userMessageId)!,
      bot: this.getMessage(row.reply_id as string)!,
    };
  }

  /** The user's message that a reply answers. */
  questionFor(conversationId: string, reply: Message): Message {
    return toMessage(this.get(
      "SELECT * FROM messages WHERE conversation_id = ? AND sender = 'user' AND seq < ? ORDER BY seq DESC LIMIT 1",
      conversationId, reply.seq,
    )!);
  }

  lastReply(conversationId: string): Message | null {
    const row = this.get(
      "SELECT * FROM messages WHERE conversation_id = ? AND sender = 'bot' ORDER BY seq DESC LIMIT 1", conversationId,
    );
    return row ? toMessage(row) : null;
  }

  /** A message that shows a paper and asks nothing. */
  addPaperMessage(conversationId: string, part: Part): Message {
    const id = randomUUID();
    this.addMessage(conversationId, id, 'user', [part], 'complete');
    return this.getMessage(id)!;
  }

  saveMessage(message: Message): void {
    this.run(
      'UPDATE messages SET parts = ?, status = ?, error = ?, revision = ? WHERE id = ?',
      JSON.stringify(message.parts), message.status,
      message.error && JSON.stringify(message.error), message.revision, message.id,
    );
  }

  messages(conversationId: string, limit: number, before = Number.MAX_SAFE_INTEGER): MessagePage {
    const rows = this.all(
      'SELECT * FROM messages WHERE conversation_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?',
      conversationId, before, limit + 1,
    );
    return { messages: rows.slice(0, limit).reverse().map(toMessage), hasMore: rows.length > limit };
  }

  // Papers

  findPaper(arxivId: string, version: number): Paper | null {
    const row = this.get(`${PAPERS} WHERE papers.arxiv_id = ? AND version = ?`, arxivId, version);
    return row ? toPaper(row) : null;
  }

  /** Saves a paper with the chat it is for, so none is left without one. Keeps a copy that is already saved. */
  addPaperTo(conversationId: string, paper: Omit<Paper, 'abstractOnly'>): Paper {
    return this.transaction(() => {
      this.run(
        `INSERT OR IGNORE INTO papers (id, arxiv_id, version, title, authors, abstract, sections, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        randomUUID(), paper.arxivId, paper.version, paper.title, JSON.stringify(paper.authors), paper.abstract,
        JSON.stringify(paper.sections), Date.now(),
      );
      this.run(
        `INSERT OR IGNORE INTO conversation_papers (conversation_id, paper_id, added_at)
         SELECT ?, id, ? FROM papers WHERE arxiv_id = ? AND version = ?`,
        conversationId, Date.now(), paper.arxivId, paper.version,
      );
      return this.findPaper(paper.arxivId, paper.version)!;
    });
  }

  papersIn(conversationId: string): Paper[] {
    return this.all(
      `${PAPERS} JOIN conversation_papers ON paper_id = papers.id
       WHERE conversation_id = ? ORDER BY added_at, conversation_papers.rowid`,
      conversationId,
    ).map(toPaper);
  }

  arxivIdsIn(conversationId: string): string[] {
    return this.all(
      'SELECT DISTINCT arxiv_id FROM papers JOIN conversation_papers ON paper_id = papers.id WHERE conversation_id = ?',
      conversationId,
    ).map((row) => row.arxiv_id as string);
  }

  findStatus(arxivId: string): PaperStatus | null {
    const row = this.get('SELECT * FROM paper_statuses WHERE arxiv_id = ?', arxivId);
    return row ? {
      arxivId,
      notice: row.status as PaperStatus['notice'],
      detailsUrl: row.details_url as string | null,
      checkedAt: row.checked_at as number,
    } : null;
  }

  /** Returns false, saving nothing, if no version of the paper is saved. */
  saveStatus({ arxivId, notice, detailsUrl, checkedAt }: PaperStatus): boolean {
    if (!this.get('SELECT 1 FROM papers WHERE arxiv_id = ?', arxivId)) return false;
    this.run(
      'INSERT OR REPLACE INTO paper_statuses (arxiv_id, status, details_url, checked_at) VALUES (?, ?, ?, ?)',
      arxivId, notice, detailsUrl, checkedAt,
    );
    return true;
  }

  /** Replies still marked as streaming were cut off when Outpost last closed. */
  markInterrupted(): void {
    this.run("UPDATE messages SET status = 'interrupted', revision = revision + 1 WHERE status = 'streaming'");
  }

  private migrate(): void {
    const version = Number(this.get('PRAGMA user_version')!.user_version);
    if (version > MIGRATIONS.length) {
      throw new Error('This data folder was made by a newer version of Outpost. Update Outpost to open it.');
    }
    this.transaction(() => {
      for (const migration of MIGRATIONS.slice(version)) this.db.exec(migration);
      this.db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    });
    this.isNew = version === 0;
  }

  private createConversation(botId: string): void {
    this.run(
      "INSERT INTO conversations (id, bot_id, state, created_at) VALUES (?, ?, 'active', ?)",
      randomUUID(), botId, Date.now(),
    );
  }

  private addMessage(
    conversationId: string, id: string, sender: Message['sender'], parts: Message['parts'], status: Message['status'],
  ): void {
    this.run(
      'INSERT INTO messages (id, conversation_id, sender, parts, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id, conversationId, sender, JSON.stringify(parts), status, Date.now(),
    );
  }

  private getMessage(id: string): Message | null {
    const row = this.get('SELECT * FROM messages WHERE id = ?', id);
    return row ? toMessage(row) : null;
  }

  private toBot(row: Row): StoredBot {
    const id = row.id as string;
    const last = this.messages(this.activeConversation(id).id, 1).messages[0];
    return {
      id,
      name: row.name as string,
      role: row.role as string,
      shape: row.shape as Bot['shape'],
      colour: row.colour as Bot['colour'],
      model: row.model as string,
      instructions: row.instructions as string,
      createdAt: row.created_at as number,
      lastMessage: last
        ? { sender: last.sender, text: previewText(last.parts).slice(0, 300), at: last.createdAt }
        : null,
    };
  }

  private get(sql: string, ...values: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...values);
  }

  private all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...values);
  }

  private run(sql: string, ...values: SQLInputValue[]): void {
    this.db.prepare(sql).run(...values);
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}

function toConversation(row: Row): Conversation {
  return {
    id: row.id as string,
    sessionId: row.claude_session_id as string | null,
  };
}

function previewText(parts: Part[]): string {
  const added = parts.flatMap((part) => (part.type === 'paper' ? [part.paper.title] : []));
  return messageText(parts) || (added.length ? `Added ${added.join(', ')}` : '');
}

function toPaper(row: Row): Paper {
  const sections = JSON.parse(row.sections as string) as Paper['sections'];
  return {
    arxivId: row.arxiv_id as string,
    version: row.version as number,
    title: row.title as string,
    authors: JSON.parse(row.authors as string),
    abstract: row.abstract as string,
    sections,
    abstractOnly: sections.length === 0,
    ...(row.notice ? { notice: row.notice as Paper['notice'] } : {}),
  };
}

function toMessage(row: Row): Message {
  return {
    seq: row.seq as number,
    id: row.id as string,
    sender: row.sender as Message['sender'],
    parts: JSON.parse(row.parts as string),
    status: row.status as Message['status'],
    error: row.error ? JSON.parse(row.error as string) : null,
    revision: row.revision as number,
    createdAt: row.created_at as number,
  };
}
