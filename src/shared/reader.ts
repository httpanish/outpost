// What the reader shows, and the notes on it. The server and the screen must agree on plain text.
import type { Place } from './anchor.ts';
import type { PaperCard, PaperStatus } from './types.ts';

/**
 * A piece of a passage. Links in papers are kept as text, since Outpost never opens them. One that leads
 * within the paper is a mention: `to` is the element ID it links to, which may have no target.
 */
export type Run =
  | { text: string; style?: 'em' | 'strong'; to?: string }
  | { tex: string; display?: true }
  | { note: Run[] };

/** One block of a paper, with arXiv's element ID when it has one. */
export type Passage =
  | { kind: 'heading'; id: string | null; depth: number; title: string }
  | { kind: 'paragraph'; id: string | null; runs: Run[] }
  /** `number` is as the paper writes it, such as "(5)". It is not part of the plain text. */
  | { kind: 'equation'; id: string | null; tex: string; number?: string }
  | { kind: 'table'; id: string | null; rows: Run[][][] }
  /** `images` are positions in the paper's figure list. `missing` marks a figure whose pictures can't be shown. */
  | { kind: 'figure'; id: string | null; images: number[]; caption: Run[]; missing?: true }
  | { kind: 'list'; id: string | null; items: Run[][] }
  | { kind: 'listing'; id: string | null; code: string };

/**
 * Where a mention leads: a passage's position, and for a reference its position in that list. `also` holds the
 * passages that belong with it, such as the rows of a captioned table or the first paragraph of a section.
 */
export interface Target { passage: number; item?: number; also?: number[] }

/** By arXiv's element ID. */
export type Targets = Record<string, Target>;

export const CELL_GAP = ' | ';
export const LINE_GAP = '\n';
const NOTE_START = ' [Note: ';
const NOTE_END = ']';

/**
 * The same form as a section's text: math as `$…$` or `$$…$$`, footnotes in brackets. Quotes, offsets and
 * bot searches all use it, so a quote in a note matches what `search_paper` searches.
 */
export function runsText(runs: Run[]): string {
  return runs.map(runText).join('');
}

export function runText(run: Run): string {
  if ('text' in run) return run.text;
  if ('tex' in run) return run.display ? `$$${run.tex}$$` : `$${run.tex}$`;
  return `${NOTE_START}${runsText(run.note)}${NOTE_END}`;
}

/** Where a footnote's own text starts, inside its plain text. */
export const NOTE_OFFSET = NOTE_START.length;

export function passageText(passage: Passage): string {
  switch (passage.kind) {
    case 'heading': return passage.title;
    case 'paragraph': return runsText(passage.runs);
    case 'equation': return `$$${passage.tex}$$`;
    case 'table': return passage.rows.map((row) => row.map(runsText).join(CELL_GAP)).join(LINE_GAP);
    case 'figure': return runsText(passage.caption);
    case 'list': return passage.items.map(runsText).join(LINE_GAP);
    case 'listing': return passage.code;
  }
}

/** The title of the section a passage is in. */
export function sectionOf(passages: Passage[], index: number): string {
  for (let at = index; at >= 0; at--) {
    const passage = passages[at]!;
    if (passage.kind === 'heading') return passage.title;
  }
  return 'Opening text';
}

export type FigureState = 'ready' | 'pending' | 'missing';

export interface ReaderPage {
  paper: PaperCard & { abstract: string };
  /** The abstract comes first, then the paper's own passages. */
  passages: Passage[];
  /** Empty for papers saved before mentions were read. */
  targets: Targets;
  figures: FigureState[];
  status: PaperStatus | null;
}

export const NOTE_LIMITS = { quoteMin: 3, quoteMax: 500, text: 5_000 } as const;

export interface Note {
  id: string;
  arxivId: string;
  /** The version it was written on. */
  version: number;
  passageId: string | null;
  sectionTitle: string;
  quote: string;
  before: string;
  after: string;
  /** Empty for a highlight. */
  text: string;
  createdAt: number;
  updatedAt: number;
}

/** A note, and where it is in the version being read. */
export interface PlacedNote extends Note {
  place: Place | null;
  /** The version it was written on is saved, so it can be shown there. */
  originalSaved: boolean;
}

/** A row on the Papers page: one arXiv number, at its newest saved version. */
export interface SavedPaper {
  arxivId: string;
  version: number;
  title: string;
  authors: string[];
  notes: number;
  /** Bots whose current chat has any version of it. */
  bots: { id: string; name: string }[];
}

/** The abstract's passage ID, the same on every paper. */
export const ABSTRACT_ID = 'abstract';

/** Abstracts from arXiv's feed keep their TeX between single dollar signs. */
export function abstractRuns(abstract: string): Run[] {
  return abstract.split(/\$([^$]+)\$/).flatMap((piece, index): Run[] =>
    index % 2 ? [{ tex: piece }] : piece ? [{ text: piece }] : []);
}
