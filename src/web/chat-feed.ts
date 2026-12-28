import { applyChange, type Message, type MessagePage, type ServerEvent } from '../shared/types.ts';

type Update = Extract<ServerEvent, { type: 'message' | 'message-change' }>;

/**
 * One bot's messages, kept in step with the server. Every change to a reply adds one to its
 * revision, so a missed change shows up as a gap and the chat is loaded again.
 */
export class ChatFeed {
  messages: Message[] = [];
  hasMore = false;
  /** Goes up each time the chat is started fresh. */
  resets = 0;
  state: 'loading' | 'ready' | 'failed' = 'loading';
  /** Updates that arrive during a load, which may be newer than what it returns. */
  private waiting: Update[] = [];
  private latestLoad = 0;

  constructor(
    private botId: string,
    private fetchPage: (query: string) => Promise<MessagePage>,
    private changed: () => void = () => {},
  ) {}

  async load(): Promise<void> {
    const load = ++this.latestLoad;
    if (this.state !== 'loading') this.waiting = [];
    this.state = 'loading';
    try {
      const page = await this.fetchPage('');
      if (load !== this.latestLoad) return;
      this.showLatest(page);
      this.state = 'ready';
      for (const update of this.waiting.splice(0)) this.apply(update);
    } catch {
      if (load !== this.latestLoad) return;
      this.state = 'failed';
    }
    this.changed();
  }

  async loadOlder(): Promise<void> {
    const first = this.messages[0];
    if (!first || !this.hasMore) return;
    const load = this.latestLoad;
    const page = await this.fetchPage(`?before=${first.seq}`);
    if (load !== this.latestLoad || this.messages[0]?.id !== first.id) return;
    this.messages = [...page.messages, ...this.messages];
    this.hasMore = page.hasMore;
    this.changed();
  }

  handle(event: ServerEvent): void {
    if (event.type === 'chat-reset' && event.botId === this.botId) {
      this.resets++;
      this.messages = [];
      this.hasMore = false;
      this.waiting = []; // These belong to the chat that just ended.
      void this.load();
      this.changed();
    } else if ((event.type === 'message' || event.type === 'message-change') && event.botId === this.botId) {
      if (this.state === 'loading') this.waiting.push(event);
      else if (this.state === 'ready') {
        this.apply(event);
        this.changed();
      }
    }
  }

  private apply(update: Update): void {
    if (this.state !== 'ready') return void this.waiting.push(update);
    const id = update.type === 'message' ? update.message.id : update.messageId;
    const current = this.messages.find((message) => message.id === id);
    if (update.type === 'message') {
      if (!current) {
        this.messages = [...this.messages, update.message].sort((a, b) => a.seq - b.seq);
      } else if (update.message.revision > current.revision) {
        this.replace(update.message);
      }
    } else if (!current || update.revision > current.revision + 1) {
      void this.load();
    } else if (update.revision === current.revision + 1) {
      this.replace({ ...current, revision: update.revision, parts: applyChange(current.parts, update.change) });
    }
  }

  private replace(next: Message): void {
    this.messages = this.messages.map((message) => (message.id === next.id ? next : message));
  }

  /** Keeps older messages already on screen if they join up with the newest page. */
  private showLatest(page: MessagePage): void {
    const first = page.messages[0];
    const joins = first && this.messages.some((message) => message.id === first.id);
    const older = joins ? this.messages.filter((message) => message.seq < first.seq) : [];
    this.messages = [...older, ...page.messages];
    if (!older.length) this.hasMore = page.hasMore;
  }
}
