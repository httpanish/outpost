import { parseDocument } from 'htmlparser2';
import { runsText, type Passage, type Run, type Targets } from '../shared/reader.ts';
import type { Paper, Section } from '../shared/types.ts';

/** The parts of a parsed page this file needs. */
interface Node { type: string; data?: string; name?: string; attribs?: Record<string, string>; children?: Node[] }

/** Some papers have a page that only says "see the PDF". Real papers are far longer than this. */
const SHORTEST_PAPER = 1_000;

const DEPTHS: Record<string, number> = {
  ltx_part: 1, ltx_chapter: 1, ltx_section: 1, ltx_appendix: 1, ltx_bibliography: 1, ltx_index: 1,
  ltx_subsection: 2, ltx_subsubsection: 3,
};
const SKIPPED_TAGS = new Set(['script', 'style', 'nav', 'button', 'svg', 'footer', 'header']);
const SKIPPED_CLASSES = [
  'ltx_title_document', 'ltx_authors', 'ltx_abstract', 'ltx_note_mark', 'ltx_listing_data', 'ltx_TOC', 'ltx_dates',
];
const PARAGRAPHS = new Set(['p', 'table', 'figure', 'figcaption', 'pre', 'ul', 'ol', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const LINES = new Set(['div', 'li', 'tr', 'br']);

export type Metadata = Omit<Paper, 'abstractOnly' | 'sections'>;

/** Reads arXiv's search feed for a single paper. Returns null if there is no such paper. */
export function readMetadata(xml: string): Metadata | null {
  const entry = find(parseDocument(xml, { xmlMode: true }), (node) => node.name === 'entry');
  if (!entry) return null;
  const field = (name: string) => {
    const node = entry.children?.find((child) => child.name === name);
    return node ? oneLine(plain(node)) : '';
  };
  const id = /\/abs\/(.+)v(\d+)$/.exec(field('id'));
  if (!id) return null;
  return {
    arxivId: id[1]!,
    version: Number(id[2]),
    title: field('title'),
    abstract: field('summary'),
    authors: (entry.children ?? []).filter((child) => child.name === 'author').map((author) => oneLine(plain(author))),
  };
}

/** Splits an arXiv web page into sections. Returns none if the page holds no real text. */
export function readSections(html: string): Section[] {
  const article = find(parseDocument(html), (node) => hasClass(node, 'ltx_document'));
  if (!article) return [];
  const sections: Section[] = [{ title: 'Full text', depth: 1, text: '' }];
  collect(article, sections);
  const [opening, ...rest] = sections.map((section) => ({ ...section, text: clean(section.text) }));
  if (rest.length) opening!.title = 'Opening text';
  const found = opening!.text ? [opening!, ...rest] : rest;
  return found.reduce((total, section) => total + section.text.length, 0) < SHORTEST_PAPER ? [] : found;
}

/** Adds the text under `node` to the last section, starting new sections as they appear. */
function collect(node: Node, sections: Section[]): void {
  const add = (text: string) => { sections.at(-1)!.text += text; };
  if (node.type === 'text') return add(node.data!.replace(/[ \t\r\n]+/g, ' '));
  const name = node.name ?? '';
  if (SKIPPED_TAGS.has(name) || SKIPPED_CLASSES.some((skipped) => hasClass(node, skipped))) return;

  if (name === 'math') {
    const tex = node.attribs?.alttext ?? '';
    return add(node.attribs?.display === 'block' ? `$$${tex}$$` : `$${tex}$`);
  }
  const depth = classes(node).map((one) => DEPTHS[one]).find((found) => found !== undefined);
  if (name === 'section' && depth !== undefined) {
    const heading = node.children?.find((child) => hasClass(child, 'ltx_title'));
    const title: Section[] = [{ title: '', depth, text: '' }];
    if (heading) for (const child of heading.children ?? []) collect(child, title);
    sections.push({ title: oneLine(title[0]!.text) || 'Untitled section', depth, text: '' });
    for (const child of node.children ?? []) if (child !== heading) collect(child, sections);
    return;
  }

  const note = hasClass(node, 'ltx_note_content');
  const newLines = PARAGRAPHS.has(name) ? 2 : LINES.has(name) ? 1 : 0;
  if (note) add(' [Note: ');
  breakLine(sections.at(-1)!, newLines);
  for (const child of node.children ?? []) collect(child, sections);
  if (hasClass(node, 'ltx_td')) add(' | ');
  if (note) add(']');
  breakLine(sections.at(-1)!, newLines);
}

/** Ends the text with at least this many line breaks, so nested blocks don't add up. */
function breakLine(section: Section, wanted: number): void {
  if (!wanted) return;
  let end = section.text.length;
  let found = 0;
  for (; end > 0 && /\s/.test(section.text[end - 1]!); end--) if (section.text[end - 1] === '\n') found++;
  if (found < wanted) section.text = section.text.slice(0, end) + '\n'.repeat(wanted);
}

function clean(text: string): string {
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/[ |]*\n[ ]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function plain(node: Node): string {
  return node.type === 'text' ? node.data! : (node.children ?? []).map(plain).join('');
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const classes = (node: Node) => node.attribs?.class?.split(/\s+/) ?? [];
const hasClass = (node: Node, name: string) => classes(node).includes(name);

function find(node: Node, test: (node: Node) => boolean): Node | null {
  if (test(node)) return node;
  for (const child of node.children ?? []) {
    const found = find(child, test);
    if (found) return found;
  }
  return null;
}

/** A figure's path under the paper's web folder. Folders are allowed, but no `..` and nothing that needs escaping. */
export const FIGURE_NAME = /^(?:[\w-]+\/){0,4}[\w.-]{1,100}\.(?:png|jpe?g|gif|webp|svg)$/i;

export interface ReadPassages {
  passages: Passage[];
  /** Where the paper's mentions lead. Only references have targets so far. */
  targets: Targets;
  /** Figure names, in the order they first appear. */
  figures: string[];
}

/** Splits an arXiv web page into the passages the reader shows, keeping arXiv's element IDs. */
export function readPassages(html: string, paperId: string): ReadPassages {
  const article = find(parseDocument(html), (node) => hasClass(node, 'ltx_document'));
  const found: ReadPassages = { passages: [], targets: {}, figures: [] };
  if (article) blocks(article, { ...found, paperId, id: null });
  return found;
}

interface Walk extends ReadPassages {
  paperId: string;
  /** The ID of the `ltx_para` around a paragraph, which arXiv gives instead of one on the paragraph. */
  id: string | null;
}

function blocks(node: Node, walk: Walk): void {
  const name = node.name ?? '';
  if (node.type !== 'tag' || SKIPPED_TAGS.has(name) || SKIPPED_CLASSES.some((skipped) => hasClass(node, skipped))) return;
  const id = node.attribs?.id ?? null;
  const add = (passage: Passage) => void walk.passages.push(passage);

  const depth = classes(node).map((one) => DEPTHS[one]).find((found) => found !== undefined);
  if (name === 'section' && depth !== undefined) {
    const heading = node.children?.find((child) => hasClass(child, 'ltx_title'));
    const title = heading ? oneLine(runsText(inline(heading))) : '';
    add({ kind: 'heading', id, depth, title: title || 'Untitled section' });
    for (const child of node.children ?? []) if (child !== heading) blocks(child, walk);
    return;
  }
  if (name === 'table' && (hasClass(node, 'ltx_equation') || hasClass(node, 'ltx_equationgroup'))) {
    const rows = findAll(node, (one) => one.name === 'tr' && findAll(one, isMath).length > 0);
    const equations = rows.map((row) => ({ id: row.attribs?.id ?? id, tex: findAll(row, isMath).map(texOf).join(' ') }));
    // A single equation can be split across rows, around its = sign.
    const shown = hasClass(node, 'ltx_equationgroup') ? equations : [{ id, tex: equations.map((one) => one.tex).join(' ') }];
    for (const equation of shown) if (equation.tex.trim()) add({ kind: 'equation', ...equation });
    return;
  }
  if (name === 'table' && hasClass(node, 'ltx_tabular')) return add(table(node, id));
  if (name === 'figure') {
    // arXiv embeds vector figures as objects, and draws some others straight into the page.
    const pictures = findAll(node, (one) => one.name === 'img' || one.name === 'object' || hasClass(one, 'ltx_picture'));
    const images = pictures.flatMap((picture) => figure(picture.attribs?.[picture.name === 'object' ? 'data' : 'src'] ?? '', walk));
    const caption = node.children?.find((child) => child.name === 'figcaption') ?? find(node, (one) => one.name === 'figcaption');
    add({ kind: 'figure', id, images, caption: caption ? inline(caption) : [], ...(pictures.length && !images.length ? { missing: true as const } : {}) });
    for (const tabular of findAll(node, (one) => one.name === 'table' && hasClass(one, 'ltx_tabular'))) {
      add(table(tabular, tabular.attribs?.id ?? id));
    }
    return;
  }
  if (name === 'ul' || name === 'ol') {
    const items = (node.children ?? []).filter((child) => child.name === 'li')
      .map((item) => ({ item, runs: inline(item) })).filter(({ runs }) => runs.length);
    for (const [index, { item }] of items.entries()) {
      const entry = hasClass(item, 'ltx_bibitem') && item.attribs?.id;
      if (entry) walk.targets[entry] = { passage: walk.passages.length, item: index };
    }
    if (items.length) add({ kind: 'list', id, items: items.map(({ runs }) => runs) });
    return;
  }
  if (name === 'pre' || hasClass(node, 'ltx_listing')) {
    const lines = findAll(node, (one) => hasClass(one, 'ltx_listingline'));
    const code = lines.length ? lines.map((line) => plain(line).replace(/\u00a0/g, ' ').trimEnd()).join('\n') : plain(node);
    if (code.trim()) add({ kind: 'listing', id, code });
    return;
  }
  // Titles outside the sections above: paragraph headings, theorems and proofs. They lead the text after them in bold.
  if (/^h[1-6]$/.test(name) && hasClass(node, 'ltx_title')) {
    const title = oneLine(runsText(inline(node)));
    if (title) add({ kind: 'paragraph', id, runs: [{ text: title, style: 'strong' }] });
    return;
  }
  if (name === 'p' || (name === 'math' && node.attribs?.display === 'block')) {
    const runs = inline({ type: 'tag', name: 'span', children: [node] });
    if (runs.length) add({ kind: 'paragraph', id: id ?? walk.id, runs });
    return;
  }
  const inside = hasClass(node, 'ltx_para') ? { ...walk, id } : walk;
  for (const child of node.children ?? []) blocks(child, inside);
  // The copy above shares the lists, so passages added inside it are already in `walk`.
}

function table(node: Node, id: string | null): Passage {
  const rows = findAll(node, (one) => one.name === 'tr')
    .map((row) => (row.children ?? []).filter((cell) => cell.name === 'td' || cell.name === 'th').map((cell) => inline(cell)))
    .filter((row) => row.length);
  return { kind: 'table', id, rows };
}

/** Returns the figure's position in the paper's list, or nothing for an address outside its web folder. */
function figure(src: string, walk: Walk): number[] {
  let url: URL;
  try {
    url = new URL(src, `https://arxiv.org/html/${walk.paperId}`);
  } catch {
    return [];
  }
  const folder = `/html/${walk.paperId}/`;
  if (url.origin !== 'https://arxiv.org' || !url.pathname.startsWith(folder) || url.search) return [];
  const name = url.pathname.slice(folder.length);
  if (!FIGURE_NAME.test(name)) return [];
  const known = walk.figures.indexOf(name);
  if (known >= 0) return [known];
  walk.figures.push(name);
  return [walk.figures.length - 1];
}

const isMath = (node: Node) => node.name === 'math';
const texOf = (node: Node) => node.attribs?.alttext ?? '';

/** The text inside a block, as runs, with spacing tidied the way section text is. */
function inline(node: Node): Run[] {
  const runs: Run[] = [];
  for (const child of node.children ?? []) collectRuns(child, runs, {});
  return tidyRuns(runs);
}

/** What the text inside a node takes from the nodes around it. */
type Inherited = Pick<Extract<Run, { text: string }>, 'style' | 'to'>;

function collectRuns(node: Node, runs: Run[], inherited: Inherited): void {
  if (node.type === 'text') return void runs.push({ text: node.data!, ...inherited });
  const name = node.name ?? '';
  if (SKIPPED_TAGS.has(name) || SKIPPED_CLASSES.some((skipped) => hasClass(node, skipped))) return;
  if (name === 'math') {
    const display = node.attribs?.display === 'block';
    return void runs.push({ tex: texOf(node), ...(display ? { display: true as const } : {}) });
  }
  if (hasClass(node, 'ltx_note_content')) return void runs.push({ note: inline(node) });
  if (name === 'br') return void runs.push({ text: ' ' });
  const own = name === 'em' || name === 'i' || hasClass(node, 'ltx_emph') || hasClass(node, 'ltx_font_italic')
    ? 'em'
    : name === 'b' || name === 'strong' || hasClass(node, 'ltx_font_bold') ? 'strong' : undefined;
  const to = name === 'a' ? /^#(.+)$/.exec(node.attribs?.href ?? '')?.[1] : undefined;
  const inside: Inherited = { ...inherited, ...(own ? { style: own } : {}), ...(to ? { to } : {}) };
  for (const child of node.children ?? []) collectRuns(child, runs, inside);
}

/** Collapses spaces across runs, trims the ends and joins neighbours that look and lead the same. */
function tidyRuns(runs: Run[]): Run[] {
  const tidy: Run[] = [];
  let afterSpace = true;
  for (const run of runs) {
    if (!('text' in run)) {
      tidy.push(run);
      afterSpace = false;
      continue;
    }
    let text = run.text.replace(/\s+/g, ' ');
    if (afterSpace) text = text.replace(/^ /, '');
    if (!text) continue;
    afterSpace = text.endsWith(' ');
    const last = tidy.at(-1);
    if (last && 'text' in last && last.style === run.style && last.to === run.to) last.text += text;
    else tidy.push({ ...run, text });
  }
  while (tidy.length) {
    const last = tidy.at(-1)!;
    if (!('text' in last)) break;
    last.text = last.text.replace(/ $/, '');
    if (last.text) break;
    tidy.pop();
  }
  return tidy;
}

function findAll(node: Node, test: (node: Node) => boolean): Node[] {
  return (node.children ?? []).flatMap((child) => [...(test(child) ? [child] : []), ...findAll(child, test)]);
}
