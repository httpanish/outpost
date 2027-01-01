import { useSyncExternalStore } from 'react';
import type { Bot, BotFields, ChatPage, FoundPaper, Model, PaperStatus, ServerEvent, Shape, Status } from '../shared/types.ts';
import { api } from './api.ts';
import { ChatFeed } from './chat-feed.ts';
import type { SavedPaper } from '../shared/reader.ts';
import { ReaderFeed } from './reader-data.ts';
import { setupProblem } from './format.ts';

export interface Draft {
  text: string;
  /** Reused if sending is tried again, so the server can spot a repeat. */
  id: string;
}

/** Everything the screen shows, kept current by the server's event stream. */
class Store {
  bots: Bot[] | null = null;
  connected = true;
  status: Status | null = null;
  statusError = false;
  models: Model[] = [];
  images: Shape[] = [];
  drafts = new Map<string, Draft>();
  /** Where each chat was scrolled to when it was last left, by bot. */
  chatPlaces = new Map<string, { top: number; following: boolean }>();
  /** Papers that could not be added after their form was closed, by bot. */
  paperProblems = new Map<string, string>();
  /** The Papers page's list. Null until that page is first opened. */
  savedPapers: SavedPaper[] | null = null;
  savedPapersFailed = false;

  /** By arXiv number, so every card for a paper agrees. */
  private statuses = new Map<string, PaperStatus>();
  private feeds = new Map<string, ChatFeed>();
  /** By paper version, as `paperId` writes it. */
  private readers = new Map<string, ReaderFeed>();
  private listeners = new Set<() => void>();
  private version = 0;
  private frame = 0;
  private botEvents = 0;
  private papersAsked = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  snapshot = () => this.version;

  /** Text can arrive hundreds of times a second, so draw at most once per frame. */
  changed = () => {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.publish();
    });
  };

  private publish(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  connect(): void {
    void this.loadStatus();
    void this.loadModels();
    void api<Shape[]>('GET', '/characters').then((images) => { this.images = images; this.changed(); }, () => {});
    this.openEvents();
  }

  feed(botId: string): ChatFeed {
    let feed = this.feeds.get(botId);
    if (!feed) {
      feed = new ChatFeed(botId, async (query) => {
        const page = await api<ChatPage>('GET', `/bots/${botId}/messages${query}`);
        page.statuses.forEach(this.putStatus);
        return page;
      }, this.changed);
      this.feeds.set(botId, feed);
      void feed.load();
    }
    return feed;
  }

  reader(paper: string): ReaderFeed {
    let reader = this.readers.get(paper);
    if (!reader) {
      reader = new ReaderFeed(paper, this.changed);
      this.readers.set(paper, reader);
      void reader.load();
    }
    return reader;
  }

  /** Puts a quote from the reader in a chat's message box, below any draft. Sends nothing. */
  quoteInChat(botId: string, quote: string): void {
    const draft = this.drafts.get(botId)?.text.trimEnd();
    this.setDraft(botId, `${draft ? `${draft}\n\n` : ''}${quote}\n\n`);
  }

  /** Loading a chat again also makes the server check its papers, if they are due. */
  reopen(botId: string): void {
    const feed = this.feed(botId);
    if (feed.state !== 'loading') void feed.load();
  }

  /** Loads the Papers page's list. Later events keep it current once it has been opened. */
  async loadPapers(): Promise<void> {
    const asked = ++this.papersAsked;
    try {
      const papers = await api<SavedPaper[]>('GET', '/papers');
      if (asked !== this.papersAsked) return;
      [this.savedPapers, this.savedPapersFailed] = [papers, false];
    } catch {
      if (asked !== this.papersAsked) return;
      this.savedPapersFailed = true;
    }
    this.changed();
  }

  private reloadPapers(): void {
    if (this.savedPapers !== null || this.savedPapersFailed) void this.loadPapers();
  }

  async loadStatus(refresh = false): Promise<void> {
    try {
      this.status = await api<Status>('GET', `/status${refresh ? '?refresh=1' : ''}`);
      this.statusError = false;
    } catch {
      this.statusError = true;
    }
    this.changed();
  }

  async loadModels(): Promise<void> {
    this.models = await api<Model[]>('GET', '/models').catch(() => this.models);
    this.changed();
  }

  async saveBot(id: string | null, fields: Partial<BotFields>): Promise<Bot> {
    const bot = await (id ? api<Bot>('PATCH', `/bots/${id}`, fields) : api<Bot>('POST', '/bots', fields));
    this.putBot(bot);
    return bot;
  }

  async deleteBot(id: string): Promise<void> {
    await api('DELETE', `/bots/${id}`);
    this.dropBot(id);
  }

  startFresh = (id: string) => api<void>('POST', `/bots/${id}/start-fresh`);
  retry = (id: string, messageId: string) => api<void>('POST', `/bots/${id}/messages/${messageId}/retry`);
  addPaper = (id: string, link: string) => api<void>('POST', `/bots/${id}/papers`, { link });
  searchPapers = (id: string, query: string, signal: AbortSignal) =>
    api<FoundPaper[]>('GET', `/bots/${id}/papers/search?query=${encodeURIComponent(query)}`, undefined, signal);

  setPaperProblem(botId: string, problem: string | null): void {
    if (problem) this.paperProblems.set(botId, problem);
    else this.paperProblems.delete(botId);
    this.changed();
  }

  stop = (id: string) => api<void>('POST', `/bots/${id}/stop`);

  setDraft(botId: string, text: string): void {
    this.drafts.set(botId, { text, id: crypto.randomUUID() });
    this.publish(); // Waiting for a frame would lose letters typed quickly.
  }

  async send(botId: string): Promise<void> {
    const draft = this.drafts.get(botId);
    if (!draft?.text.trim()) return;
    await api('POST', `/bots/${botId}/messages`, draft);
    if (this.drafts.get(botId) === draft) this.drafts.delete(botId);
    this.changed();
  }

  private openEvents(): void {
    const events = new EventSource('/api/events');
    events.onopen = () => {
      this.connected = true;
      this.changed();
      // Anything could have changed while disconnected.
      void this.loadBots();
      for (const feed of this.feeds.values()) void feed.load();
      for (const reader of this.readers.values()) void reader.loadNotes();
      this.reloadPapers();
    };
    events.onmessage = (message) => this.handle(JSON.parse(message.data) as ServerEvent);
    events.onerror = () => {
      this.connected = false;
      this.changed();
      if (events.readyState === EventSource.CLOSED) setTimeout(() => this.openEvents(), 1000);
    };
  }

  private async loadBots(): Promise<void> {
    const before = this.botEvents;
    try {
      const bots = await api<Bot[]>('GET', '/bots');
      if (before !== this.botEvents) return void this.loadBots();
      this.bots = bots;
      this.changed();
    } catch {
      setTimeout(() => void this.loadBots(), 1000);
    }
  }

  private handle(event: ServerEvent): void {
    if (event.type === 'bot') {
      this.botEvents++;
      const renamed = this.bots?.find((bot) => bot.id === event.bot.id)?.name !== event.bot.name;
      this.putBot(event.bot);
      if (renamed) this.reloadPapers();
    } else if (event.type === 'bot-deleted') {
      this.botEvents++;
      this.dropBot(event.botId);
      this.reloadPapers();
    } else if (event.type === 'paper-status') {
      this.putStatus(event.status);
      this.changed();
    } else if (event.type === 'notes') {
      for (const reader of this.readers.values()) if (reader.arxivId === event.arxivId) void reader.loadNotes();
      this.reloadPapers();
    } else if (event.type === 'paper-figure') {
      this.readers.get(event.paper)?.setFigure(event.index, event.state);
    } else {
      this.feeds.get(event.botId)?.handle(event);
      if (event.type === 'message' && event.message.sender === 'bot') this.recheckSetup(event.message.error?.code, event.message.status);
    }
  }

  /** A reply shows whether the last setup check is still right. */
  private recheckSetup(code: string | undefined, status: string): void {
    if (code === 'signed_out' || code === 'not_installed' || (setupProblem(this.status) && status === 'complete')) {
      void this.loadStatus(true);
    }
  }

  statusOf = (arxivId: string) => this.statuses.get(arxivId);

  /** A page can arrive after a newer event. */
  private putStatus = (status: PaperStatus) => {
    const known = this.statuses.get(status.arxivId);
    if (!known || known.checkedAt <= status.checkedAt) this.statuses.set(status.arxivId, status);
  };

  private putBot(bot: Bot): void {
    const others = (this.bots ?? []).filter((other) => other.id !== bot.id);
    this.bots = [...others, bot];
    this.changed();
  }

  private dropBot(id: string): void {
    this.bots = (this.bots ?? []).filter((bot) => bot.id !== id);
    this.feeds.delete(id);
    this.drafts.delete(id);
    this.paperProblems.delete(id);
    this.changed();
  }
}

export const store = new Store();

/** Draws again only when this paper's status changes. */
export function usePaperStatus(arxivId: string): PaperStatus | undefined {
  return useSyncExternalStore(store.subscribe, () => store.statusOf(arxivId));
}

export function useStore(): Store {
  useSyncExternalStore(store.subscribe, store.snapshot);
  return store;
}
