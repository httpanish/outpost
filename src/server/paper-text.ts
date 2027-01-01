import { parseDocument } from 'htmlparser2';
import { runsText, type Passage, type Run, type Target, type Targets } from '../shared/reader.ts';
import type { Paper, Section } from '../shared/types.ts';

/** The parts of a parsed page this file needs. */
interface Node { type: string; data?: string; name?: string; attribs?: Record<string, string>; children?: Node[]; parent?: Node | null }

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
  /** Where the paper's mentions lead. A mention of something the reader doesn't show has no target. */
  targets: Targets;
  /** Figure names, in the order they first appear. */
  figures: string[];
}

/** Splits an arXiv web page into the passages the reader shows, keeping arXiv's element IDs. */
export function readPassages(html: string, paperId: string): ReadPassages {
  const article = find(parseDocument(html), (node) => hasClass(node, 'ltx_document'));
  const walk: Walk = { passages: [], figures: [], paperId, id: null, targets: new Map(), titles: new Set() };
  if (article) blocks(article, walk);
  return { passages: walk.passages, targets: article ? findTargets(article, walk) : {}, figures: walk.figures };
}

interface Walk extends Omit<ReadPassages, 'targets'> {
  paperId: string;
  /** The ID of the `ltx_para` around a paragraph, which arXiv gives instead of one on the paragraph. */
  id: string | null;
  /** What each element leads to, in the page's order. Findable passages and references only, not a figure's tables. */
  targets: Map<Node, Target>;
  /** Passages that only name what follows them, such as "Theorem 1." */
  titles: Set<number>;
}

/** Looks up every mentioned ID. arXiv often puts one on a wrapper, which leads to the first passage inside it. */
function findTargets(article: Node, walk: Walk): Targets {
  const elements = new Map<string, Node>();
  for (const node of findAll(article, (one) => Boolean(one.attribs?.id))) {
    if (!elements.has(node.attribs!.id!)) elements.set(node.attribs!.id!, node);
  }
  const known = [...walk.targets];
  const targets: [string, Target][] = [];
  for (const id of mentionedIds(walk.passages)) {
    const element = elements.get(id);
    if (!element) continue;
    const exact = walk.targets.get(element);
    const [node, target] = (exact ? [element, exact] : known.find(([node]) => isWithin(node, element)) ?? targetAround(element, walk)) ?? [];
    if (!node || !target) continue;
    const also = target.also ?? shownWithTitle(node, target.passage, known, walk);
    targets.push([id, { ...target, ...(also.length ? { also } : {}) }]);
  }
  return Object.fromEntries(targets);
}

/** The passage an element is part of, such as a figure for one of its panels. Being in a section isn't enough. */
function targetAround(element: Node, { targets }: Walk): [Node, Target] | undefined {
  for (let node = element.parent; node && node.name !== 'section'; node = node.parent) {
    const target = targets.get(node);
    if (target) return [node, target];
  }
  return undefined;
}

/** A title says little alone. A section's is shown with its first paragraph, and any other with what it names. */
function shownWithTitle(title: Node, at: number, known: [Node, Target][], { passages, titles }: Walk): number[] {
  const first = passages[at]!;
  if (first.kind === 'heading') {
    // The first paragraph can be in a subsection, but not in the next section.
    const next = passages.findIndex((passage, index) => index > at && (passage.kind === 'heading'
      ? passage.depth <= first.depth
      : passage.kind === 'paragraph' && !titles.has(index)));
    return next > 0 && passages[next]!.kind === 'paragraph' ? [next] : [];
  }
  const named = titles.has(at) && known.some(([node, target]) => target.passage === at + 1 && isWithin(node, title.parent!));
  return named ? [at + 1] : [];
}

function isWithin(node: Node, wrapper: Node): boolean {
  for (let at: Node | null | undefined = node; at; at = at.parent) if (at === wrapper) return true;
  return false;
}

function mentionedIds(passages: Passage[]): Set<string> {
  const ids = new Set<string>();
  const read = (runs: Run[]): void => {
    for (const run of runs) {
      if ('note' in run) read(run.note);
      else if ('text' in run && run.to !== undefined) ids.add(run.to);
    }
  };
  for (const passage of passages) {
    if (passage.kind === 'paragraph') read(passage.runs);
    if (passage.kind === 'figure') read(passage.caption);
    if (passage.kind === 'list') passage.items.forEach(read);
    if (passage.kind === 'table') passage.rows.flat().forEach(read);
  }
  return ids;
}

const captionOf = (figure: Node) => figure.children?.find((child) => child.name === 'figcaption');

/** The "10" of "Figure 10: Results", or null for a part such as "(a)". IDs don't tell the two apart. */
function floatNumber(figure: Node): string | null {
  const caption = figure.name === 'figure' && captionOf(figure);
  return (caption && /^\p{L}[\p{L}.]*\s*(?:[A-Z]\.?)?(?:\d+\.)*(\d+)/u.exec(oneLine(plain(caption)))?.[1]) || null;
}

function blocks(node: Node, walk: Walk): void {
  const name = node.name ?? '';
  if (node.type !== 'tag' || SKIPPED_TAGS.has(name) || SKIPPED_CLASSES.some((skipped) => hasClass(node, skipped))) return;
  const id = node.attribs?.id ?? null;
  const add = (passage: Passage, from = node) => {
    walk.targets.set(from, { passage: walk.passages.length });
    walk.passages.push(passage);
  };

  const depth = classes(node).map((one) => DEPTHS[one]).find((found) => found !== undefined);
  if (name === 'section' && depth !== undefined) {
    const heading = node.children?.find((child) => hasClass(child, 'ltx_title'));
    const title = heading ? oneLine(runsText(inline(heading))) : '';
    add({ kind: 'heading', id, depth, title: title || 'Untitled section' }, heading ?? node);
    for (const child of node.children ?? []) if (child !== heading) blocks(child, walk);
    return;
  }
  if (name === 'table' && (hasClass(node, 'ltx_equation') || hasClass(node, 'ltx_equationgroup'))) {
    const rows = findAll(node, (one) => one.name === 'tr' && findAll(one, isMath).length > 0);
    // A single equation can be split across rows, around its = sign.
    const equations = hasClass(node, 'ltx_equationgroup')
      ? rows.map((row) => ({ from: row, id: row.attribs?.id ?? id, maths: findAll(row, isMath) }))
      : [{ from: node, id, maths: rows.flatMap((row) => findAll(row, isMath)) }];
    for (const { from, id, maths } of equations) {
      const tex = maths.map(texOf).join(' ');
      const tag = find(from, isEquationNumber);
      const number = tag && oneLine(plain(tag));
      if (tex.trim()) add({ kind: 'equation', id, tex, ...(number ? { number } : {}) }, from);
    }
    // One equation can take several rows, so an ID around them leads to the first and shows the rest with it.
    for (const wrapper of [node, ...findAll(node, (one) => one.name === 'tbody')]) {
      const rows = equations.flatMap(({ from }) => walk.targets.get(from) && isWithin(from, wrapper) ? walk.targets.get(from)!.passage : []);
      if (rows.length > 1) walk.targets.set(wrapper, { passage: rows[0]!, also: rows.slice(1) });
    }
    return;
  }
  if (name === 'table' && hasClass(node, 'ltx_tabular')) return add(table(node, id));
  if (name === 'figure') {
    // arXiv embeds vector figures as objects, and draws some others straight into the page.
    // Papers place numbered floats side by side in one figure to save space. Each is a passage of its own.
    const floats = findAll(node, (one) => floatNumber(one) !== null);
    const own = (test: (one: Node) => boolean) => findAll(node, test).filter((one) => !floats.some((float) => isWithin(one, float)));
    const pictures = own(isPicture);
    const images = pictures.flatMap((picture) => figure(picture.attribs?.[picture.name === 'object' ? 'data' : 'src'] ?? '', walk));
    const caption = captionOf(node) ?? own((one) => one.name === 'figcaption')[0];
    const tables = own(isTabular);
    // arXiv can leave a table's rows beside the float with its caption, so they go with that instead.
    const captionOnly = floats.find((float) => /T\d+$/.test(float.attribs?.id ?? '') && !find(float, (one) => isPicture(one) || isTabular(one)));
    // A figure that only holds other floats side by side has nothing of its own to show.
    if (caption || pictures.length || tables.length || !floats.length) add({ kind: 'figure', id, images, caption: caption ? inline(caption) : [], ...(pictures.length && !images.length ? { missing: true as const } : {}) });
    const addTables = (under: Node) => {
      const shown = walk.targets.get(under);
      if (shown) shown.also = tables.map((_, index) => walk.passages.length + index);
      for (const tabular of tables) walk.passages.push(table(tabular, tabular.attribs?.id ?? id));
    };
    if (!captionOnly) addTables(node);
    for (const float of floats) {
      if (!floats.some((other) => other !== float && isWithin(float, other))) blocks(float, walk);
      if (tables.length && float === captionOnly) addTables(float);
    }
    // With no caption of its own, the figure has the ID of one of its floats: Figures 9 and 10 share "S4.F10".
    const named = floats.find((float) => floatNumber(float) === /\d+$/.exec(id ?? '')?.[0]);
    const same = !captionOf(node) && named && walk.targets.get(named);
    if (same) walk.targets.set(node, same);
    return;
  }
  if (name === 'ul' || name === 'ol') {
    const items = (node.children ?? []).filter((child) => child.name === 'li')
      .map((item) => ({ item, runs: inline(item) })).filter(({ runs }) => runs.length);
    const references = items.filter(({ item }) => hasClass(item, 'ltx_bibitem'));
    for (const reference of references) walk.targets.set(reference.item, { passage: walk.passages.length, item: items.indexOf(reference) });
    const list: Passage = { kind: 'list', id, items: items.map(({ runs }) => runs) };
    // A mention of an entry left out for having no text shouldn't lead to the whole reference list.
    if (references.length) walk.passages.push(list);
    else if (items.length) add(list);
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
    if (title) {
      walk.titles.add(walk.passages.length);
      add({ kind: 'paragraph', id, runs: [{ text: title, style: 'strong' }] });
    }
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

const isPicture = (node: Node) => node.name === 'img' || node.name === 'object' || hasClass(node, 'ltx_picture');
const isTabular = (node: Node) => node.name === 'table' && hasClass(node, 'ltx_tabular');
const isMath = (node: Node) => node.name === 'math';
const isEquationNumber = (node: Node) => hasClass(node, 'ltx_tag_equation') || hasClass(node, 'ltx_tag_equationgroup');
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
