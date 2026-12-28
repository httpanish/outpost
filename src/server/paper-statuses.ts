import type { PaperStatus, ServerEvent } from '../shared/types.ts';
import type { Database } from './db.ts';
import type { OpenAlex } from './openalex.ts';

/** OpenAlex rebuilds its notices every night. */
const STALE_AFTER_MS = 24 * 60 * 60_000;
const RETRY_AFTER_MS = 10 * 60_000;
const CHECKS_AT_ONCE = 4;

/** Keeps each paper's retraction status up to date. A failed check is never more than a missing status. */
export class PaperStatuses {
  private checking = new Map<string, Promise<PaperStatus | null>>();
  /** When a paper's last check failed, by arXiv number. */
  private failedAt = new Map<string, number>();
  private running = 0;
  private waiting: (() => void)[] = [];

  constructor(
    private db: Database,
    private openAlex: OpenAlex,
    private emit: (event: ServerEvent) => void,
    private log: (message: string) => void,
    private shutdown: AbortSignal,
  ) {}

  /** What is known now about the papers in a chat. Starts checking any that are due. */
  inChat(conversationId: string): PaperStatus[] {
    return this.db.arxivIdsIn(conversationId).flatMap((arxivId) => {
      void this.check(arxivId);
      return this.known(arxivId) ?? [];
    });
  }

  known(arxivId: string): PaperStatus | null {
    const saved = this.db.findStatus(arxivId);
    if (saved || !this.failedAt.has(arxivId)) return saved;
    return { arxivId, notice: 'unknown', detailsUrl: null, checkedAt: 0 };
  }

  /** Returns a recent status, asking OpenAlex if needed. Null if there is none. Never throws. */
  check(arxivId: string): Promise<PaperStatus | null> {
    const saved = this.db.findStatus(arxivId);
    if (saved && Date.now() - saved.checkedAt < STALE_AFTER_MS) return Promise.resolve(saved);
    const failedAt = this.failedAt.get(arxivId);
    if (failedAt !== undefined && Date.now() - failedAt < RETRY_AFTER_MS) return Promise.resolve(null);
    let check = this.checking.get(arxivId);
    if (!check) {
      check = this.ask(arxivId).finally(() => this.checking.delete(arxivId));
      this.checking.set(arxivId, check);
    }
    return check;
  }

  private async ask(arxivId: string): Promise<PaperStatus | null> {
    if (this.running >= CHECKS_AT_ONCE) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running++;
    try {
      const status = { arxivId, ...await this.openAlex.status(arxivId, this.shutdown), checkedAt: Date.now() };
      if (this.shutdown.aborted) return null;
      this.failedAt.delete(arxivId);
      // Without a saved paper, it is still downloading. Its status is then saved along with it.
      if (this.db.saveStatus(status)) this.emit({ type: 'paper-status', status });
      return status;
    } catch (error) {
      if (this.shutdown.aborted) return null;
      this.log(`Could not check a paper with OpenAlex: ${String(error)}`);
      this.failedAt.set(arxivId, Date.now());
      if (!this.db.findStatus(arxivId)) this.emit({ type: 'paper-status', status: this.known(arxivId)! });
      return null;
    } finally {
      // Hands its place to the next check, if there is one.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
