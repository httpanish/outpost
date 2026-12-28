import { paperId, type EngineError, type Section } from '../shared/types.ts';
import { readMetadata, readSections, type Metadata } from './paper-text.ts';

export interface PaperLink {
  id: string;
  version: number | null;
}

const LINK = /(?<![\w.-])(?:https?:\/\/)?(?:www\.|export\.)?arxiv\.org\/(?:abs|html|pdf)\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7}))(?:v(\d+))?(?!\d)/gi;

/** Finds arXiv links in text. Only the paper number is used, so no other address can be fetched. */
export function findLinks(text: string): PaperLink[] {
  const links = new Map<string, PaperLink>();
  for (const [, id, version] of text.matchAll(LINK)) {
    links.set(`${id}v${version}`, { id: id!, version: version ? Number(version) : null });
  }
  return [...links.values()];
}

/** Reads a single paper number, with or without the rest of its link. */
export function findPaperNumber(text: string): PaperLink | null {
  const links = findLinks(text);
  const [link, ...others] = links.length ? links : findLinks(`arxiv.org/abs/${text.trim().replace(/^arxiv:\s*/i, '')}`);
  return link && !others.length ? link : null;
}

export class PaperProblem extends Error {
  constructor(readonly error: EngineError, cause?: unknown) {
    super(error.message, { cause });
  }
}
const notFound = () => new PaperProblem({
  code: 'paper_not_found', message: 'arXiv has no paper with that number or version. Check the link, then send it again.',
});
const unavailable = (cause: unknown) => new PaperProblem({
  code: 'arxiv_unavailable', message: "Outpost can't get papers from arXiv right now. Check your internet connection, then try again.",
}, cause);

/** arXiv allows one request at a time, at most every three seconds. */
export class Arxiv {
  private fetch: typeof globalThis.fetch;
  private gapMs: number;
  private last: Promise<unknown> = Promise.resolve();
  private nextAt = 0;

  constructor({ fetch = globalThis.fetch, gapMs = 3_000 }: { fetch?: typeof globalThis.fetch; gapMs?: number } = {}) {
    this.fetch = fetch;
    this.gapMs = gapMs;
  }

  async describe(link: PaperLink, signal: AbortSignal): Promise<Metadata> {
    const id = link.version ? `${link.id}v${link.version}` : link.id;
    const feed = await this.get(`https://export.arxiv.org/api/query?id_list=${id}`, signal);
    const metadata = feed === null ? null : readMetadata(feed);
    if (!metadata) throw notFound();
    return metadata;
  }

  /** Empty when arXiv has no readable web version. */
  async sections(paper: Metadata, signal: AbortSignal): Promise<Section[]> {
    const page = await this.get(`https://arxiv.org/html/${paperId(paper)}`, signal);
    if (page === null) return [];
    try {
      return readSections(page);
    } catch {
      return []; // A page too strange to read is no better than a missing one.
    }
  }

  /** Returns null for a page that doesn't exist. */
  private async get(url: string, signal: AbortSignal): Promise<string | null> {
    const turn = this.last.then(async () => {
      await wait(this.nextAt - Date.now(), signal);
      try {
        const response = await this.fetch(url, {
          headers: { 'user-agent': 'Outpost/0.1' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`arXiv answered ${response.status}`);
        return await response.text();
      } finally {
        this.nextAt = Date.now() + this.gapMs;
      }
    });
    this.last = turn.catch(() => {});
    try {
      // Stop must not wait for other papers in the queue.
      return await unlessAborted(turn, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      throw unavailable(error);
    }
  }
}

/** Cleans up after itself, because one signal can last as long as the server. */
async function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function wait(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (ms <= 0) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await unlessAborted(new Promise((done) => (timer = setTimeout(done, ms))), signal);
  } finally {
    clearTimeout(timer);
  }
}
