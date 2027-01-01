import { ARXIV_NUMBER, paperId, type EngineError, type Section } from '../shared/types.ts';
import { FIGURE_NAME, readMetadata, readPassages, readSections, type Metadata, type ReadPassages } from './paper-text.ts';
import { unlessAborted, wait } from './wait.ts';

export interface PaperLink {
  id: string;
  version: number | null;
}

const LINK = new RegExp(
  String.raw`(?<![\w.-])(?:https?:\/\/)?(?:www\.|export\.)?arxiv\.org\/(?:abs|html|pdf)\/(${ARXIV_NUMBER})(?:v(\d+))?(?!\d)`, 'gi',
);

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

const PDF_BYTES = 50 * 1024 * 1024;
const FIGURE_BYTES = 5 * 1024 * 1024;

/** A PDF or figure over Outpost's size limit. */
export class TooLarge extends Error {}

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
    const feed = await this.text(`https://export.arxiv.org/api/query?id_list=${id}`, signal);
    const metadata = feed === null ? null : readMetadata(feed);
    if (!metadata) throw notFound();
    return metadata;
  }

  /** Empty when arXiv has no readable web version. */
  async read(paper: Pick<Metadata, 'arxivId' | 'version'>, signal: AbortSignal): Promise<{ sections: Section[] } & ReadPassages> {
    const empty = { sections: [], passages: [], targets: {}, figures: [] };
    const page = await this.text(`https://arxiv.org/html/${paperId(paper)}`, signal);
    if (page === null) return empty;
    let sections: Section[];
    try {
      sections = readSections(page);
    } catch {
      return empty; // A page too strange to read is no better than a missing one.
    }
    // A page with too little text has no passages either, so the two views agree.
    if (!sections.length) return empty;
    try {
      return { sections, ...readPassages(page, paperId(paper)) };
    } catch {
      return { sections, passages: [], targets: {}, figures: [] }; // Bots can still read it. The reader offers the PDF.
    }
  }

  /** The original PDF. Null if arXiv has none. */
  pdf(paper: Pick<Metadata, 'arxivId' | 'version'>, signal: AbortSignal): Promise<Uint8Array | null> {
    return this.bytes(`https://arxiv.org/pdf/${paperId(paper)}`, signal, PDF_BYTES, 60_000);
  }

  /** A figure from the paper's web version. `name` must be one `readPassages` found. */
  figure(paper: Pick<Metadata, 'arxivId' | 'version'>, name: string, signal: AbortSignal): Promise<Uint8Array | null> {
    if (!FIGURE_NAME.test(name)) throw new Error('Not a figure name.');
    return this.bytes(`https://arxiv.org/html/${paperId(paper)}/${name}`, signal, FIGURE_BYTES, 30_000);
  }

  private text(url: string, signal: AbortSignal): Promise<string | null> {
    return this.get(url, signal, 30_000, (response) => response.text());
  }

  private bytes(url: string, signal: AbortSignal, limit: number, timeoutMs: number): Promise<Uint8Array | null> {
    return this.get(url, signal, timeoutMs, async (response) => {
      if (Number(response.headers.get('content-length') ?? 0) > limit) {
        await response.body?.cancel();
        throw new TooLarge();
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > limit) throw new TooLarge();
        chunks.push(chunk);
      }
      const all = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
      return all;
    });
  }

  /** Returns null for a page that doesn't exist. */
  private async get<T>(url: string, signal: AbortSignal, timeoutMs: number, read: (response: Response) => Promise<T>): Promise<T | null> {
    const turn = this.last.then(async () => {
      await wait(this.nextAt - Date.now(), signal);
      try {
        const response = await this.fetch(url, {
          headers: { 'user-agent': 'Outpost/0.1' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`arXiv answered ${response.status}`);
        return await read(response);
      } finally {
        this.nextAt = Date.now() + this.gapMs;
      }
    });
    this.last = turn.catch(() => {});
    try {
      // Stop must not wait for other papers in the queue.
      return await unlessAborted(turn, signal);
    } catch (error) {
      if (signal.aborted || error instanceof TooLarge) throw error;
      throw unavailable(error);
    }
  }
}
