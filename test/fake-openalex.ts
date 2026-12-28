// Stands in for OpenAlex, using the shapes it really returned on 28 December 2026.
const ARXIV = { id: 'https://openalex.org/S4306400194', display_name: 'arXiv' };
const SSRN = { id: 'https://openalex.org/S4210172589', display_name: 'SSRN Electronic Journal' };

export interface FakeWork {
  title: string | null;
  /** Without an arXiv number, the arXiv location has an address that can't be read. */
  arxiv?: string;
  authors?: string[];
  citations?: number;
  abstract?: Record<string, number[]> | null;
  pulled?: boolean;
  retracted?: boolean;
  notice?: string;
}

export const GROKFAST: FakeWork = {
  title: 'Grokfast: Accelerated Grokking by Amplifying Slow Gradients', arxiv: '2405.20233',
  authors: ['Jaerin Lee', 'Bong Gyun Kang', 'Kihoon Kim', 'Kyoung Mu Lee'], citations: 61,
  abstract: { the: [1, 4], One: [0], puzzling: [2], of: [3], grokking: [5] },
};

export class FakeOpenAlex {
  requests: URL[] = [];
  signals: AbortSignal[] = [];
  userAgents: (string | null)[] = [];
  offline = false;
  /** The daily allowance is used up, and refills in this many seconds. */
  refillsIn: number | null = null;
  /** Too many requests in one second. */
  busy = false;
  results: FakeWork[] = [];
  /** Papers that can be looked up by arXiv number. */
  works = new Map<string, FakeWork>();
  /** Held requests, for testing Stop and slow checks. */
  hold: Promise<void> | null = null;

  searches = () => this.requests.filter((url) => url.pathname === '/works');
  lookups = () => this.requests.filter((url) => url.pathname !== '/works');

  fetch = async (input: string | URL | Request, options?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    this.requests.push(url);
    if (options?.signal) this.signals.push(options.signal);
    this.userAgents.push(new Headers(options?.headers).get('user-agent'));
    if (this.hold) {
      await Promise.race([
        this.hold,
        new Promise((_, reject) => options?.signal?.addEventListener('abort', () => reject(options.signal!.reason))),
      ]);
    }
    if (this.offline) throw new TypeError('fetch failed');
    if (this.busy) return Response.json({ error: 'Too many requests', reason: 'requests_per_second' }, { status: 429, headers: { 'retry-after': '1' } });
    if (url.pathname === '/works') {
      if (this.refillsIn !== null) {
        return Response.json({ error: 'Too many requests', reason: 'daily_budget' }, { status: 429, headers: { 'retry-after': String(this.refillsIn) } });
      }
      return Response.json({ meta: { count: this.results.length }, results: this.results.map(toWork) });
    }
    const id = /^\/works\/doi:10\.48550\/arXiv\.(.+)$/.exec(decodeURIComponent(url.pathname))?.[1];
    const work = id && this.works.get(id);
    return work ? Response.json(toWork(work)) : Response.json({ error: 'Not Found', message: 'Work not found' }, { status: 404 });
  };
}

function toWork(work: FakeWork) {
  return {
    id: 'https://openalex.org/W4399270715',
    title: work.title,
    // Wrong on purpose: OpenAlex really dates Grokfast to 2026.
    publication_year: 2026,
    cited_by_count: work.citations ?? 0,
    is_retracted: work.retracted ?? false,
    is_pulled: work.pulled ?? false,
    pull_notice_works: work.notice ? [{ id: work.notice, display_name: 'Retraction Note', link_type: 'retraction' }] : [],
    authorships: (work.authors ?? []).map((display_name) => ({ author: { id: 'https://openalex.org/A1', display_name } })),
    abstract_inverted_index: work.abstract ?? null,
    locations: [
      { landing_page_url: 'https://doi.org/10.2139/ssrn.7190905', source: SSRN },
      { landing_page_url: 'https://example.com/unknown', source: null },
      { landing_page_url: work.arxiv ? `http://arxiv.org/abs/${work.arxiv}` : 'http://arxiv.org/odd', source: ARXIV },
    ],
  };
}
