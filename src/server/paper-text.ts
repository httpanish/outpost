import { parseDocument } from 'htmlparser2';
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
