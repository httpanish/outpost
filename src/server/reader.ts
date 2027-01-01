import { CONTEXT, findNote } from '../shared/anchor.ts';
import {
  ABSTRACT_ID, abstractRuns, NOTE_LIMITS, passageText, sectionOf,
  type FigureState, type Note, type Passage, type PlacedNote, type ReaderPage, type SavedPaper, type Targets,
} from '../shared/reader.ts';
import { paperId, readPaperId, type Paper, type ServerEvent } from '../shared/types.ts';
import type { NotesOnPaper } from '../engine/index.ts';
import { PaperProblem, TooLarge, type Arxiv } from './arxiv.ts';
import { RequestError } from './chats.ts';
import type { Database, PaperVersion } from './db.ts';
import type { PaperFiles } from './paper-files.ts';
import type { ReadPassages } from './paper-text.ts';

/** More would take minutes to fetch, given arXiv's gap between requests. */
export const FIGURES_PER_PAPER = 60;

export interface NewNote {
  /** The passage's position in the reader's list. */
  passage: number;
  start: number;
  end: number;
  text: string;
}

/** Owns what the reader shows: passages, figures, the original PDF and notes. */
export class Reader {
  /** Work already going for a paper, so two tabs don't fetch the same thing. */
  private fetching = new Map<string, Promise<unknown>>();
  /** Figures that couldn't be fetched since Outpost started, by paper. */
  private failedFigures = new Map<string, Set<number>>();

  constructor(
    private db: Database,
    private arxiv: Arxiv,
    private files: PaperFiles,
    private emit: (event: ServerEvent) => void,
    private log: (message: string) => void,
    private signal: AbortSignal,
  ) {}

  saved(): SavedPaper[] {
    return this.db.savedPapers();
  }

  async page(ref: string): Promise<ReaderPage> {
    const paper = this.paper(ref);
    const text = await this.text(paper);
    const passages = withAbstract(paper, text.passages);
    const figures = await Promise.all(text.figures.map(async (name, index): Promise<FigureState> => {
      if (await this.files.hasFigure(paper, index, name)) return 'ready';
      return index >= FIGURES_PER_PAPER || this.failedFigures.get(paperId(paper))?.has(index) ? 'missing' : 'pending';
    }));
    if (figures.includes('pending')) void this.fetchFigures(paper, text.figures);
    const { arxivId, version, title, authors, abstract } = paper;
    // A paper bots can read may still have a web page the reader can't draw. Its PDF is then the way to read it.
    const abstractOnly = paper.abstractOnly || !text.passages.length;
    return {
      paper: { arxivId, version, title, authors, abstract, abstractOnly },
      passages,
      targets: movedBy(passages.length - text.passages.length, text.targets),
      figures,
      status: this.db.findStatus(arxivId),
    };
  }

  async notes(ref: string): Promise<PlacedNote[]> {
    const paper = this.paper(ref);
    const searchable = withAbstract(paper, (await this.text(paper)).passages).map(toSearchable);
    const saved = new Set(this.db.savedVersions(paper.arxivId));
    return this.db.notesOn(paper.arxivId).map((note) => ({
      ...note,
      place: findNote(note, searchable),
      originalSaved: saved.has(note.version),
    }));
  }

  async addNote(ref: string, wanted: NewNote): Promise<PlacedNote> {
    const paper = this.paper(ref);
    const passages = withAbstract(paper, (await this.text(paper)).passages);
    const passage = passages[wanted.passage];
    if (!passage) throw new RequestError(400, 'invalid', 'That passage is not in this paper.');
    const text = passageText(passage);
    const { start, end } = wanted;
    if (start < 0 || end > text.length || start >= end) throw new RequestError(400, 'invalid', 'That text is not in the passage.');
    const quote = text.slice(start, end);
    if (quote.trim().length < NOTE_LIMITS.quoteMin) throw new RequestError(400, 'invalid', 'Select a little more text.');
    if (quote.length > NOTE_LIMITS.quoteMax) {
      throw new RequestError(400, 'invalid', `Select up to ${NOTE_LIMITS.quoteMax} characters.`);
    }
    const note = this.db.addNote({
      arxivId: paper.arxivId,
      version: paper.version,
      passageId: passage.id,
      sectionTitle: sectionOf(passages, wanted.passage),
      quote,
      before: text.slice(Math.max(0, start - CONTEXT), start),
      after: text.slice(end, end + CONTEXT),
      text: wanted.text,
    });
    this.emit({ type: 'notes', arxivId: paper.arxivId });
    return { ...note, place: { passage: wanted.passage, start, end }, originalSaved: true };
  }

  updateNote(id: string, text: string): Note {
    if (!this.db.getNote(id)) throw noNote();
    const note = this.db.updateNote(id, text)!;
    this.emit({ type: 'notes', arxivId: note.arxivId });
    return note;
  }

  deleteNote(id: string): void {
    const note = this.db.getNote(id);
    if (!note) throw noNote();
    this.db.deleteNote(id);
    this.emit({ type: 'notes', arxivId: note.arxivId });
  }

  /** Notes on each paper in a chat, and whether each is in the chat's version. */
  notesForBot(papers: Paper[]): NotesOnPaper[] {
    return papers.flatMap((paper) => {
      const notes = this.db.notesOn(paper.arxivId);
      if (!notes.length) return [];
      // Passages are the text notes were taken from. Papers saved before the reader and never opened in it have
      // only sections, whose text is close enough to find most quotes.
      const passages = this.db.readerText(paper.arxivId, paper.version)?.passages;
      const searchable = passages?.length
        ? withAbstract(paper, passages).map(toSearchable)
        : [{ id: null, text: paper.abstract }, ...paper.sections.map((section) => ({ id: null, text: section.text }))];
      return [{ paper, notes: notes.map((note) => ({ note, found: findNote(note, searchable) !== null })) }];
    });
  }

  /** Downloads the original PDF if it isn't kept yet. */
  async preparePdf(ref: string): Promise<void> {
    const paper = this.paper(ref);
    if (await this.files.hasPdf(paper)) return;
    await this.once(`pdf ${paperId(paper)}`, async () => {
      let bytes: Uint8Array | null;
      try {
        bytes = await this.arxiv.pdf(paper, this.signal);
      } catch (error) {
        if (error instanceof TooLarge) throw new RequestError(413, 'pdf_too_large', 'This PDF is too large to keep.');
        if (error instanceof PaperProblem && error.cause) this.log(`Could not reach arXiv: ${String(error.cause)}`);
        throw new RequestError(503, 'arxiv_unavailable', "Outpost can't get the PDF from arXiv right now.");
      }
      if (!bytes) throw new RequestError(404, 'no_pdf', 'arXiv has no PDF for this version.');
      // The paper may have been deleted during the download, or while saving.
      if (!this.db.findPaper(paper.arxivId, paper.version)) return;
      await this.files.savePdf(paper, bytes);
      if (!this.db.findPaper(paper.arxivId, paper.version)) await this.forget([paper]);
    });
  }

  async pdf(ref: string): Promise<Uint8Array> {
    const bytes = await this.files.readPdf(this.paper(ref));
    if (!bytes) throw new RequestError(404, 'not_found', 'The PDF has not been downloaded yet.');
    return bytes;
  }

  async figure(ref: string, index: number): Promise<{ bytes: Uint8Array; type: string }> {
    const paper = this.paper(ref);
    const name = this.db.readerText(paper.arxivId, paper.version)?.figures[index];
    const figure = name === undefined ? null : await this.files.readFigure(paper, index, name);
    if (!figure) throw new RequestError(404, 'not_found', 'That figure is not available.');
    return figure;
  }

  /** Removes the files of deleted papers. */
  async forget(papers: PaperVersion[]): Promise<void> {
    await this.files.remove(papers).catch((error) => this.log(`Could not remove a paper's files: ${String(error)}`));
  }

  private paper(ref: string): Paper {
    const wanted = readPaperId(ref);
    const paper = wanted && this.db.findPaper(wanted.arxivId, wanted.version);
    if (!paper) throw new RequestError(404, 'not_found', "That paper isn't saved in Outpost.");
    return paper;
  }

  /** Papers saved before the reader get their web page again, once. */
  private async text(paper: Paper): Promise<ReadPassages> {
    const saved = this.db.readerText(paper.arxivId, paper.version);
    if (saved?.passages) return { ...saved, passages: saved.passages };
    await this.once(`text ${paperId(paper)}`, async () => {
      const read = await this.arxiv.read(paper, this.signal).catch((error) => {
        if (error instanceof PaperProblem && error.cause) this.log(`Could not reach arXiv: ${String(error.cause)}`);
        throw new RequestError(503, 'arxiv_unavailable',
          "Outpost can't get this paper from arXiv right now. Check your internet connection, then try again.");
      });
      this.db.saveReaderText(paper, read);
    });
    const fetched = this.db.readerText(paper.arxivId, paper.version);
    if (!fetched?.passages) throw new RequestError(404, 'not_found', "That paper isn't saved in Outpost.");
    return { ...fetched, passages: fetched.passages };
  }

  /** Top first, through arXiv's queue. Closing the reader doesn't stop them. */
  private fetchFigures(paper: Paper, names: string[]): Promise<unknown> {
    const id = paperId(paper);
    return this.once(`figures ${id}`, async () => {
      const failed = this.failedFigures.get(id) ?? new Set<number>();
      this.failedFigures.set(id, failed);
      for (const [index, name] of names.slice(0, FIGURES_PER_PAPER).entries()) {
        if (failed.has(index) || await this.files.hasFigure(paper, index, name)) continue;
        if (!this.db.findPaper(paper.arxivId, paper.version) || this.signal.aborted) return;
        let bytes: Uint8Array | null = null;
        try {
          bytes = await this.arxiv.figure(paper, name, this.signal);
        } catch (error) {
          if (this.signal.aborted) return;
          if (error instanceof PaperProblem && error.cause) this.log(`Could not reach arXiv: ${String(error.cause)}`);
        }
        // The paper may have been deleted during the download.
        if (bytes && this.db.findPaper(paper.arxivId, paper.version)) {
          await this.files.saveFigure(paper, index, name, bytes);
          if (!this.db.findPaper(paper.arxivId, paper.version)) return void await this.forget([paper]);
          this.emit({ type: 'paper-figure', paper: id, index, state: 'ready' });
        } else {
          failed.add(index);
          this.emit({ type: 'paper-figure', paper: id, index, state: 'missing' });
        }
      }
    }).catch((error) => this.log(`Could not save a figure: ${String(error)}`));
  }

  private once<T>(key: string, work: () => Promise<T>): Promise<T> {
    const going = this.fetching.get(key) as Promise<T> | undefined;
    if (going) return going;
    const started = work().finally(() => this.fetching.delete(key));
    this.fetching.set(key, started);
    return started;
  }
}

const noNote = () => new RequestError(404, 'not_found', 'That note no longer exists.');

/** Every paper starts with its abstract, so it can be noted even without a web version. */
function withAbstract(paper: Paper, passages: Passage[]): Passage[] {
  return [
    { kind: 'heading', id: null, depth: 1, title: 'Abstract' },
    { kind: 'paragraph', id: ABSTRACT_ID, runs: abstractRuns(paper.abstract) },
    ...passages,
  ];
}

/** Targets are saved as positions in the paper's own passages, before the abstract is put in front. */
function movedBy(before: number, targets: Targets): Targets {
  return Object.fromEntries(Object.entries(targets).map(([id, target]) => [id, {
    ...target,
    passage: target.passage + before,
    ...(target.also ? { also: target.also.map((passage) => passage + before) } : {}),
  }]));
}

const toSearchable = (passage: Passage) => ({ id: passage.id, text: passageText(passage) });
