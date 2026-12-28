import { z } from 'zod';
import type { Notice, PaperMatch, PaperStatus } from '../shared/types.ts';
import { findPaperNumber } from './arxiv.ts';

const ADDRESS = 'https://api.openalex.org/works';
const ARXIV_SOURCE = 'https://openalex.org/S4306400194';
const MOST_RESULTS = 8;
/** More than are shown, because some repeat or have no readable arXiv number. The price is the same. */
const RESULTS_ASKED = 20;
const SEARCH_TIMEOUT_MS = 30_000;
const STATUS_TIMEOUT_MS = 10_000;
const PAGE = /^https:\/\/openalex\.org\/W\d+$/;

const flags = { is_retracted: z.boolean().nullish(), is_pulled: z.boolean().nullish() };
const work = z.object({
  ...flags,
  title: z.string().nullish(),
  cited_by_count: z.number().nullish(),
  authorships: z.array(z.object({ author: z.object({ display_name: z.string().nullish() }).nullish() })).nullish(),
  abstract_inverted_index: z.record(z.string(), z.array(z.number())).nullish(),
  locations: z.array(z.object({
    landing_page_url: z.string().nullish(),
    source: z.object({ id: z.string() }).nullish(),
  })).nullish(),
});
const record = z.object({
  ...flags,
  id: z.string(),
  pull_notice_works: z.array(z.object({ id: z.string() })).nullish(),
});
const searchAnswer = z.object({ results: z.array(work) });
const refusal = z.object({ reason: z.string() });

/** Its cause never includes what was searched for. */
export class SearchProblem extends Error {
  constructor(readonly reason: 'daily_limit' | 'unavailable', cause?: unknown) {
    super(`OpenAlex search: ${reason}`, { cause });
  }
}

/** Finds arXiv papers, and notices about them. Works without a key, on a small daily allowance shared by everyone on the network. */
export class OpenAlex {
  private fetch: typeof globalThis.fetch;
  /** When the daily allowance refills, if it is used up. */
  private refillsAt = 0;

  constructor({ fetch = globalThis.fetch }: { fetch?: typeof globalThis.fetch } = {}) {
    this.fetch = fetch;
  }

  /** Throws `SearchProblem`, or the signal's reason if aborted. */
  async search(query: string, signal: AbortSignal): Promise<PaperMatch[]> {
    if (Date.now() < this.refillsAt) throw new SearchProblem('daily_limit');
    const url = new URL(ADDRESS);
    url.search = String(new URLSearchParams({
      search: query,
      filter: `locations.source.id:${ARXIV_SOURCE.split('/').at(-1)}`,
      include_pulled: 'true',
      'per-page': String(RESULTS_ASKED),
      select: Object.keys(work.shape).join(','),
    }));
    try {
      const response = await this.get(url, signal, SEARCH_TIMEOUT_MS);
      if (response.status === 429) await this.checkAllowance(response);
      if (!response.ok) throw new Error(`OpenAlex answered ${response.status}`);
      return toMatches(searchAnswer.parse(await response.json()).results);
    } catch (error) {
      signal.throwIfAborted();
      throw error instanceof SearchProblem ? error : new SearchProblem('unavailable', error);
    }
  }

  /** Looks up one paper, which is free. Asking for several in one request is not. */
  async status(arxivId: string, signal: AbortSignal): Promise<Pick<PaperStatus, 'notice' | 'detailsUrl'>> {
    const url = new URL(`${ADDRESS}/doi:10.48550/arXiv.${arxivId}`);
    url.search = String(new URLSearchParams({ select: Object.keys(record.shape).join(',') }));
    const response = await this.get(url, signal, STATUS_TIMEOUT_MS);
    if (response.status === 404) return { notice: 'unknown', detailsUrl: null };
    if (!response.ok) throw new Error(`OpenAlex answered ${response.status}`);
    const found = record.parse(await response.json());
    const pages = [...(found.pull_notice_works ?? []).map(({ id }) => id), found.id];
    return { notice: toNotice(found), detailsUrl: pages.find((page) => PAGE.test(page)) ?? null };
  }

  private async checkAllowance(response: Response): Promise<void> {
    const answer = refusal.safeParse(await response.json().catch(() => null));
    if (answer.data?.reason !== 'daily_budget') return;
    const seconds = ['retry-after', 'x-ratelimit-reset'].map((name) => Number(response.headers.get(name))).find((found) => found > 0);
    this.refillsAt = Date.now() + (seconds ?? 0) * 1000;
    throw new SearchProblem('daily_limit');
  }

  private get(url: URL, signal: AbortSignal, timeoutMs: number): Promise<Response> {
    return this.fetch(url, {
      headers: { 'user-agent': 'Outpost/0.1' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
  }
}

function toMatches(works: z.infer<typeof work>[]): PaperMatch[] {
  const matches = new Map<string, PaperMatch>();
  for (const found of works) {
    const address = found.locations?.find((location) => location.source?.id === ARXIV_SOURCE)?.landing_page_url;
    const arxivId = address && findPaperNumber(address)?.id;
    if (!arxivId || matches.has(arxivId)) continue;
    matches.set(arxivId, {
      arxivId,
      title: found.title || 'Untitled',
      authors: (found.authorships ?? []).flatMap(({ author }) => author?.display_name ?? []),
      year: yearOf(arxivId),
      citations: found.cited_by_count ?? 0,
      abstract: toText(found.abstract_inverted_index),
      notice: toNotice(found),
    });
  }
  return [...matches.values()].slice(0, MOST_RESULTS);
}

function toNotice({ is_pulled: pulled, is_retracted: retracted }: { is_pulled?: boolean | null; is_retracted?: boolean | null }): Notice {
  if (pulled) return retracted ? 'retracted' : 'withdrawn';
  return retracted ? 'retraction_notice' : 'none';
}

/** OpenAlex's own dates can be years out. arXiv numbers start with the year and month, after any subject. */
function yearOf(arxivId: string): number {
  const year = Number(arxivId.split('/').at(-1)!.slice(0, 2));
  return year > 90 ? 1900 + year : 2000 + year;
}

/** OpenAlex gives an abstract as each word's positions. */
function toText(index: Record<string, number[]> | null | undefined): string | null {
  const words = Object.entries(index ?? {}).flatMap(([word, places]) => places.map((place) => ({ word, place })));
  return words.sort((a, b) => a.place - b.place).map(({ word }) => word).join(' ') || null;
}
