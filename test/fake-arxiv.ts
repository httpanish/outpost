// Stands in for arXiv, using the page and feed shapes it really returns.
export interface FakePaper { version: number; title: string; body?: string }

const filler = 'This sentence pads the paper to a realistic length. '.repeat(30);
export const GROKFAST_BODY = `
<section id="S1" class="ltx_section"><h2 class="ltx_title"><span class="ltx_tag">1 </span>Introduction</h2>
  <div class="ltx_para"><p class="ltx_p">Grokking is <math alttext="\\times 50" display="inline"><mi>junk</mi></math> slower.<span class="ltx_note"><sup class="ltx_note_mark">1</sup><span class="ltx_note_outer"><span class="ltx_note_content"><sup class="ltx_note_mark">1</sup>A footnote.</span></span></span> ${filler}</p></div></section>
<section id="S2" class="ltx_section"><h2 class="ltx_title"><span class="ltx_tag">2 </span>Method</h2>
  <section id="S2.SS1" class="ltx_subsection"><h3 class="ltx_title"><span class="ltx_tag">2.1 </span>Filter Design</h3>
    <div class="ltx_para"><p class="ltx_p">We amplify slow gradients with a window of 100.</p></div>
    <table class="ltx_equation ltx_eqn_table"><tbody><tr><td class="ltx_eqn_cell"></td><td class="ltx_eqn_cell"><math alttext="g=h" display="block"><mi>junk</mi></math></td></tr></tbody></table>
    <table class="ltx_tabular"><tbody><tr><th class="ltx_td">Name</th><th class="ltx_td">Steps</th></tr><tr><td class="ltx_td">Grokfast</td><td class="ltx_td">790</td></tr></tbody></table>
  </section></section>
<section id="bib" class="ltx_bibliography"><h2 class="ltx_title">References</h2><ul><li class="ltx_bibitem">Power et al.</li></ul></section>`;

export class FakeArxiv {
  requests: string[] = [];
  signals: AbortSignal[] = [];
  offline = false;
  papers = new Map<string, FakePaper>([
    ['2405.20233', { version: 2, title: 'Grokfast: Accelerated Grokking', body: GROKFAST_BODY }],
    ['1412.6980', { version: 9, title: 'Adam', body: '<p class="ltx_p">See pages 1-last of adam.pdf</p>' }],
    ['math/0211159', { version: 1, title: 'The entropy formula' }],
  ]);
  /** Held requests, for testing Stop. */
  hold: Promise<void> | null = null;

  fetch = async (input: string | URL | Request, options?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    this.requests.push(url.href);
    if (options?.signal) this.signals.push(options.signal);
    if (this.hold) {
      await Promise.race([
        this.hold,
        new Promise((_, reject) => options?.signal?.addEventListener('abort', () => reject(options.signal!.reason))),
      ]);
    }
    if (this.offline) throw new TypeError('fetch failed');
    const [, id = '', version] = /^(.*?)(?:v(\d+))?$/.exec(url.searchParams.get('id_list') ?? url.pathname.replace('/html/', ''))!;
    const paper = this.papers.get(id);
    const found = paper && (!version || Number(version) <= paper.version);
    if (url.hostname === 'export.arxiv.org') {
      return new Response(`<?xml version='1.0' encoding='UTF-8'?><feed xmlns="http://www.w3.org/2005/Atom"><id>x</id><title>arXiv Query</title>${
        found ? `<entry><id>http://arxiv.org/abs/${id}v${version ?? paper.version}</id><title>${paper.title.replace(' ', '\n  ')}</title>
        <summary>About $\\times 50$ &amp; more.</summary><author><name>Jaerin Lee</name></author><author><name>Kyoung Mu Lee</name></author></entry>` : ''
      }</feed>`);
    }
    if (!found || !paper.body) return new Response('No HTML', { status: 404 });
    return new Response(`<!DOCTYPE html><html><body><nav class="ltx_TOC">Contents</nav><button>Report an issue</button>
      <article class="ltx_document"><h1 class="ltx_title ltx_title_document">${paper.title}</h1><div class="ltx_authors">Someone</div>
      <div class="ltx_abstract"><p>About it.</p></div>${paper.body}</article><footer>Site footer</footer></body></html>`);
  };
}
