// Stands in for arXiv, using the page and feed shapes it really returns.
export interface FakePaper {
  version: number;
  title: string;
  body?: string;
  /** Bodies of earlier versions, where they differ. */
  older?: Record<number, string>;
  /** Figure names on arXiv, served as tiny images. */
  figures?: string[];
}

/** A paper with the parts the reader draws, under real arXiv IDs and classes. */
export const READER_BODY = (filter = 'The slow component of the gradient is responsible for generalization.') => `
<section id="S1" class="ltx_section"><h2 class="ltx_title"><span class="ltx_tag">1 </span>Introduction</h2>
  <div id="S1.p1" class="ltx_para"><p class="ltx_p">Grokking takes <em class="ltx_emph">many</em> steps, about <math alttext="10^{5}" display="inline"><mi>junk</mi></math> of them.<span class="ltx_note"><sup class="ltx_note_mark">1</sup><span class="ltx_note_outer"><span class="ltx_note_content"><sup class="ltx_note_mark">1</sup>See the appendix.</span></span></span> ${filler}</p></div>
  <figure id="S1.F1" class="ltx_figure"><img src="2501.00001v2/curve.png" class="ltx_graphics" alt="Refer to caption"><img src="https://example.com/track.png" alt=""><img src="2501.00001v2/../../secret.png" alt="">
    <figcaption class="ltx_caption"><span class="ltx_tag">Figure 1: </span>Accuracy over time.</figcaption></figure></section>
<section id="S2" class="ltx_section"><h2 class="ltx_title"><span class="ltx_tag">2 </span>Method</h2>
  <div id="S2.p1" class="ltx_para"><p class="ltx_p">${filter}</p></div>
  <table id="S2.E1" class="ltx_equation ltx_eqn_table"><tbody><tr><td class="ltx_eqn_cell"><math alttext="g=h" display="block"><mi>junk</mi></math></td></tr></tbody></table>
  <figure id="S2.T1" class="ltx_table"><figcaption class="ltx_caption">Table 1: Steps.</figcaption><table id="S2.T1.1" class="ltx_tabular"><tbody><tr><th class="ltx_td">Name</th><th class="ltx_td">Steps</th></tr><tr><td class="ltx_td">Grokfast</td><td class="ltx_td">790</td></tr></tbody></table></figure>
  <div id="S2.p2" class="ltx_para"><ul id="S2.I1" class="ltx_itemize"><li class="ltx_item"><p class="ltx_p">First idea.</p></li><li class="ltx_item"><p class="ltx_p">Second idea.</p></li></ul></div>
  <div class="ltx_listing ltx_lstlisting"><div class="ltx_listing_data"><a href="data:text/plain;base64,eA==">⬇</a></div><div class="ltx_listingline">def&nbsp;f(x):</div><div class="ltx_listingline">&nbsp;&nbsp;return&nbsp;x</div></div>
  <section id="S2.SS0.SSS0.Px1" class="ltx_paragraph"><h5 class="ltx_title">Training details.</h5>
    <div id="S2.SS0.SSS0.Px1.p1" class="ltx_para"><p class="ltx_p">We train once.</p></div></section>
</section>
<section id="S3" class="ltx_section"><h2 class="ltx_title"><span class="ltx_tag">3 </span>Related work</h2>
  <div id="S3.p1" class="ltx_para"><p class="ltx_p">Others saw this early <cite class="ltx_cite">[<a href="#bib.bib7" title="" class="ltx_ref">7</a>, <a href="#bib.bib12" title="" class="ltx_ref">12</a>]</cite>, and <cite class="ltx_cite"><a href="#bib.bib7" title="" class="ltx_ref">Power <em class="ltx_emph">et al.</em></a></cite> named it.
    Lost: <span class="ltx_ref ltx_missing_label ltx_ref_self"></span><cite class="ltx_cite"><a href="#bib.bib99" class="ltx_ref">99</a></cite>, <a href="#constructor" class="ltx_ref">odd</a>, <a href="https://example.com/#bib.bib7" class="ltx_ref">elsewhere</a>. See <a href="#bib.bib20" class="ltx_ref">20</a>.</p></div></section>
<section id="bib" class="ltx_bibliography"><h2 class="ltx_title ltx_title_bibliography">References</h2>
  <ul class="ltx_biblist">
    <li id="bib.bib3" class="ltx_bibitem"></li>
    <li id="bib.bib7" class="ltx_bibitem"><span class="ltx_tag ltx_tag_bibitem">[7]</span>
      <span class="ltx_bibblock">Alethea Power. Grokking, as in <a href="#bib.bib12" class="ltx_ref">[12]</a>.</span> <span class="ltx_bibblock"><em class="ltx_emph">arXiv preprint</em> <a href="https://example.com/evil" class="ltx_ref">arXiv:2201.02177</a>, 2022.</span></li>
    <li id="bib.bib12" class="ltx_bibitem"><span class="ltx_tag ltx_tag_bibitem">[12]</span>
      <span class="ltx_bibblock">Ada Lovelace. Notes on the Engine. 1843. <a href="https://example.com/abs/2201.02177" class="ltx_ref">Online</a>.</span></li>
    <li id="bib.bib20" class="ltx_bibitem"><span class="ltx_bibblock">Xidong Feng. Tree search. 2024.</span> <span class="ltx_bibblock">External Links: <a href="https://example.com/evil" class="ltx_ref">2309.17179</a>, <a href="https://example.com/evil" class="ltx_ref">Link</a>.</span></li>
  </ul></section>`;

/** Vector figures: one as its own file, and one drawn straight into the page. */
const VECTOR_BODY = () => `
<section id="S1" class="ltx_section"><h2 class="ltx_title">1 Results</h2><div id="S1.p1" class="ltx_para"><p class="ltx_p">${filler}</p></div>
  <figure id="S1.F1" class="ltx_figure"><object type="image/svg+xml" data="2501.00002v1/figs/plot.svg" class="ltx_graphics"></object>
    <figcaption class="ltx_caption">Figure 1: A plot.</figcaption></figure>
  <figure id="S1.F2" class="ltx_figure"><svg class="ltx_picture"><text>junk</text></svg><figcaption class="ltx_caption">Figure 2: A drawing.</figcaption></figure></section>`;
const FAKE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><style>rect{fill:red}</style><rect width="40" height="20"/></svg>';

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
    ['2501.00001', {
      version: 2, title: 'Reading Test: A paper to read', body: READER_BODY(),
      older: { 1: READER_BODY('The slow part of the gradient matters. With λ = 5 for MNIST.') }, figures: ['curve.png'],
    }],
    ['2501.00002', { version: 1, title: 'Vector Test: Drawn figures', body: VECTOR_BODY(), figures: ['figs/plot.svg'] }],
  ]);
  /** Bytes served for every PDF. */
  pdf: Uint8Array = new TextEncoder().encode('%PDF-1.4 fake');
  /** Figures that fail to download. */
  brokenFigures = new Set<string>();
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
    const path = url.searchParams.get('id_list') ?? url.pathname.replace(/^\/(html|pdf)\//, '');
    const [, id = '', version, file] = /^(.*?)(?:v(\d+)(?:\/(.+))?)?$/.exec(path)!;
    const paper = this.papers.get(id);
    const found = paper && (!version || Number(version) <= paper.version);
    if (url.hostname === 'export.arxiv.org') {
      return new Response(`<?xml version='1.0' encoding='UTF-8'?><feed xmlns="http://www.w3.org/2005/Atom"><id>x</id><title>arXiv Query</title>${
        found ? `<entry><id>http://arxiv.org/abs/${id}v${version ?? paper.version}</id><title>${paper.title.replace(' ', '\n  ')}</title>
        <summary>About $\\times 50$ &amp; more.</summary><author><name>Jaerin Lee</name></author><author><name>Kyoung Mu Lee</name></author></entry>` : ''
      }</feed>`);
    }
    if (!found) return new Response('Not found', { status: 404 });
    if (url.pathname.startsWith('/pdf/')) return new Response(this.pdf.slice(), { headers: { 'content-type': 'application/pdf' } });
    if (file) {
      if (!paper.figures?.includes(file) || this.brokenFigures.has(file)) return new Response('Not found', { status: 404 });
      if (file.endsWith('.svg')) return new Response(FAKE_SVG, { headers: { 'content-type': 'image/svg+xml' } });
      return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { headers: { 'content-type': 'image/png' } });
    }
    const body = (version && paper.older?.[Number(version)]) || paper.body;
    if (!body) return new Response('No HTML', { status: 404 });
    return new Response(`<!DOCTYPE html><html><body><nav class="ltx_TOC">Contents</nav><button>Report an issue</button>
      <article class="ltx_document"><h1 class="ltx_title ltx_title_document">${paper.title}</h1><div class="ltx_authors">Someone</div>
      <div class="ltx_abstract"><p>About it.</p></div>${body}</article><footer>Site footer</footer></body></html>`);
  };
}
