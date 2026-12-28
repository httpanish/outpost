import type { Note, PlacedNote, ReaderPage } from '../shared/reader.ts';
import { api } from './api.ts';

const path = (paper: string) => `/papers/${encodeURIComponent(paper)}`;

/** One version of a paper as the reader shows it, kept current by the event stream. Mutated in place. */
export class ReaderFeed {
  state: 'loading' | 'ready' | 'failed' = 'loading';
  problem = '';
  page: ReaderPage | null = null;
  notes: PlacedNote[] = [];
  private notesAsked = 0;
  /** Figures can finish before the page that lists them arrives. */
  private early = new Map<number, 'ready' | 'missing'>();

  constructor(readonly paper: string, private changed: () => void) {}

  get arxivId(): string | undefined {
    return this.page?.paper.arxivId;
  }

  async load(): Promise<void> {
    this.state = 'loading';
    this.changed();
    try {
      const page = await api<ReaderPage>('GET', `${path(this.paper)}/reader`);
      for (const [index, state] of this.early) if (page.figures[index] !== undefined) page.figures[index] = state;
      this.early.clear();
      this.page = page;
      this.state = 'ready';
      await this.loadNotes();
    } catch (error) {
      this.problem = (error as Error).message;
      this.state = 'failed';
    }
    this.changed();
  }

  /** Only the latest answer counts, so an older one can't undo a newer change. */
  async loadNotes(): Promise<void> {
    const asked = ++this.notesAsked;
    const notes = await api<PlacedNote[]>('GET', `${path(this.paper)}/notes`).catch(() => null);
    if (!notes || asked !== this.notesAsked) return;
    this.notes = notes;
    this.changed();
  }

  setFigure(index: number, state: 'ready' | 'missing'): void {
    if (this.state === 'loading') this.early.set(index, state);
    if (!this.page || this.page.figures[index] === undefined) return;
    this.page.figures[index] = state;
    this.changed();
  }

  async addNote(passage: number, start: number, end: number, text: string): Promise<PlacedNote> {
    const note = await api<PlacedNote>('POST', `${path(this.paper)}/notes`, { passage, start, end, text });
    this.notesAsked++;
    this.notes = [...this.notes.filter((one) => one.id !== note.id), note];
    this.changed();
    return note;
  }

  async editNote(id: string, text: string): Promise<void> {
    const note = await api<Note>('PATCH', `/notes/${id}`, { text });
    this.notesAsked++;
    this.notes = this.notes.map((one) => (one.id === id ? { ...one, ...note } : one));
    this.changed();
  }

  async deleteNote(id: string): Promise<void> {
    await api('DELETE', `/notes/${id}`);
    this.notesAsked++;
    this.notes = this.notes.filter((one) => one.id !== id);
    this.changed();
  }

  /** Downloads the original PDF if Outpost doesn't keep it yet. */
  preparePdf = () => api<void>('POST', `${path(this.paper)}/pdf`);
  pdfUrl = () => `/api${path(this.paper)}/pdf`;
  figureUrl = (index: number) => `/api${path(this.paper)}/figures/${index}`;
}
