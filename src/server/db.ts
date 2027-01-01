// The only file that knows about SQLite. Node still marks its SQLite module experimental.
import { randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { Note, Passage, SavedPaper } from '../shared/reader.ts';
import type { Bot, BotFields, Message, MessagePage, Paper, PaperStatus, Part } from '../shared/types.ts';
import { messageText } from '../shared/types.ts';
import type { ReadPassages } from './paper-text.ts';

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
  `
  ALTER TABLE papers ADD COLUMN passages TEXT;
  ALTER TABLE papers ADD COLUMN figures TEXT;
  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    arxiv_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    passage_id TEXT,
    section_title TEXT NOT NULL,
    quote TEXT NOT NULL,
    quote_before TEXT NOT NULL,
    quote_after TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX notes_by_paper ON notes(arxiv_id, created_at);
  `,
  'ALTER TABLE papers ADD COLUMN targets TEXT;',
];

export interface Conversation {
  id: string;
  sessionId: string | null;
}
export type StoredBot = Omit<Bot, 'replying'>;
/** A paper as it arrives from arXiv. Papers saved before the reader have no passages yet. */
export type NewPaper = Omit<Paper, 'abstractOnly'> & Partial<ReadPassages>;
export interface PaperVersion { arxivId: string; version: number }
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

  /** Returns the papers it removed. Papers no other chat uses go too, unless a note was written on them. */
  deleteBot(id: string): PaperVersion[] {
    return this.transaction(() => {
      this.run('DELETE FROM bots WHERE id = ?', id);
      const unused = `FROM papers WHERE id NOT IN (SELECT paper_id FROM conversation_papers)
        AND NOT EXISTS (SELECT 1 FROM notes WHERE notes.arxiv_id = papers.arxiv_id AND notes.version = papers.version)`;
      const removed = this.all(`SELECT arxiv_id, version ${unused}`).map(toVersion);
      this.run(`DELETE ${unused}`);
      this.run('DELETE FROM paper_statuses WHERE arxiv_id NOT IN (SELECT arxiv_id FROM papers)');
      return removed;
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
  addPaperTo(conversationId: string, paper: NewPaper): Paper {
    return this.transaction(() => {
      this.run(
        `INSERT OR IGNORE INTO papers (id, arxiv_id, version, title, authors, abstract, sections, passages, targets, figures, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        randomUUID(), paper.arxivId, paper.version, paper.title, JSON.stringify(paper.authors), paper.abstract,
        JSON.stringify(paper.sections), paper.passages ? JSON.stringify(paper.passages) : null,
        paper.targets ? JSON.stringify(paper.targets) : null, paper.figures ? JSON.stringify(paper.figures) : null, Date.now(),
      );
      this.run(
        `INSERT OR IGNORE INTO conversation_papers (conversation_id, paper_id, added_at)
         SELECT ?, id, ? FROM papers WHERE arxiv_id = ? AND version = ?`,
        conversationId, Date.now(), paper.arxivId, paper.version,
      );
      return this.findPaper(paper.arxivId, paper.version)!;
    });
  }

  /** Null passages for a paper saved before the reader, and no targets for one saved before mentions. Null altogether if the paper isn't saved. */
  readerText(arxivId: string, version: number): Omit<ReadPassages, 'passages'> & { passages: Passage[] | null } | null {
    const row = this.get('SELECT passages, targets, figures FROM papers WHERE arxiv_id = ? AND version = ?', arxivId, version);
    if (!row) return null;
    return {
      passages: row.passages === null ? null : JSON.parse(row.passages as string),
      targets: row.targets === null ? {} : JSON.parse(row.targets as string),
      figures: row.figures === null ? [] : JSON.parse(row.figures as string),
    };
  }

  /** Returns false, saving nothing, if the paper was deleted meanwhile. */
  saveReaderText({ arxivId, version }: PaperVersion, text: ReadPassages): boolean {
    if (!this.findPaper(arxivId, version)) return false;
    this.run('UPDATE papers SET passages = ?, targets = ?, figures = ? WHERE arxiv_id = ? AND version = ?',
      JSON.stringify(text.passages), JSON.stringify(text.targets), JSON.stringify(text.figures), arxivId, version);
    return true;
  }

  savedVersions(arxivId: string): number[] {
    return this.all('SELECT version FROM papers WHERE arxiv_id = ? ORDER BY version', arxivId).map((row) => row.version as number);
  }

  /** One row per arXiv number, at its newest saved version. Noted papers first, latest noted first, then latest added. */
  savedPapers(): SavedPaper[] {
    const rows = this.all(`
      SELECT arxiv_id, version, title, authors,
        (SELECT COUNT(*) FROM notes WHERE notes.arxiv_id = papers.arxiv_id) AS notes,
        (SELECT MAX(rowid) FROM notes WHERE notes.arxiv_id = papers.arxiv_id) AS noted,
        (SELECT MAX(conversation_papers.rowid) FROM conversation_papers JOIN papers AS saved ON saved.id = paper_id
          WHERE saved.arxiv_id = papers.arxiv_id) AS added
      FROM papers
      WHERE version = (SELECT MAX(version) FROM papers AS saved WHERE saved.arxiv_id = papers.arxiv_id)
      ORDER BY noted IS NULL, noted DESC, added DESC`);
    return rows.map((row) => ({
      arxivId: row.arxiv_id as string,
      version: row.version as number,
      title: row.title as string,
      authors: JSON.parse(row.authors as string),
      notes: row.notes as number,
      bots: this.all(`
        SELECT DISTINCT bots.id, bots.name, bots.created_at, bots.rowid FROM bots
        JOIN conversations ON bot_id = bots.id AND state = 'active'
        JOIN conversation_papers ON conversation_id = conversations.id
        JOIN papers ON papers.id = paper_id
        WHERE arxiv_id = ? ORDER BY bots.created_at, bots.rowid`, row.arxiv_id as string,
      ).map((bot) => ({ id: bot.id as string, name: bot.name as string })),
    }));
  }

  // Notes

  notesOn(arxivId: string): Note[] {
    return this.all('SELECT * FROM notes WHERE arxiv_id = ? ORDER BY created_at, rowid', arxivId).map(toNote);
  }

  getNote(id: string): Note | null {
    const row = this.get('SELECT * FROM notes WHERE id = ?', id);
    return row ? toNote(row) : null;
  }

  addNote(note: Omit<Note, 'id' | 'createdAt' | 'updatedAt'>): Note {
    const id = randomUUID();
    const now = Date.now();
    this.run(
      `INSERT INTO notes (id, arxiv_id, version, passage_id, section_title, quote, quote_before, quote_after, text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, note.arxivId, note.version, note.passageId, note.sectionTitle, note.quote, note.before, note.after, note.text, now, now,
    );
    return this.getNote(id)!;
  }

  updateNote(id: string, text: string): Note | null {
    this.run('UPDATE notes SET text = ?, updated_at = ? WHERE id = ?', text, Date.now(), id);
    return this.getNote(id);
  }

  deleteNote(id: string): void {
    this.run('DELETE FROM notes WHERE id = ?', id);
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

function toVersion(row: Row): PaperVersion {
  return { arxivId: row.arxiv_id as string, version: row.version as number };
}

function toNote(row: Row): Note {
  return {
    id: row.id as string,
    arxivId: row.arxiv_id as string,
    version: row.version as number,
    passageId: row.passage_id as string | null,
    sectionTitle: row.section_title as string,
    quote: row.quote as string,
    before: row.quote_before as string,
    after: row.quote_after as string,
    text: row.text as string,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  };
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
