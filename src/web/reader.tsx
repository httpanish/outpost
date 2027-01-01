import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NOTE_LIMITS, passageText, sectionOf, type PlacedNote, type ReaderPage } from '../shared/reader.ts';
import { paperId, type Bot } from '../shared/types.ts';
import { BackIcon } from './icons.tsx';
import { LookupCard, openLookup, type OpenLookup } from './lookup-card.tsx';
import { NotesPane, quoteLine, type DraftNote } from './notes-pane.tsx';
import { PassageView, readSelection, type Mark, type Selected } from './passages.tsx';
import { PdfView } from './pdf-view.tsx';
import { navigate, readerPath } from './route.ts';
import { StatusBadge } from './status-badge.tsx';
import { usePaperStatus, useStore } from './store.ts';
import type { ReaderFeed } from './reader-data.ts';

const CODE_OPEN = 'outpost.codePaneOpen';

/** Remembered per browser only, and the reader works without it. */
function remembered(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
}
function remember(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Storage can be blocked. The pane then starts folded each time.
  }
}

/** `bot` is the chat it was opened from, or null when opened from the Papers page. */
export function Reader({ bot, paper }: { bot: Bot | null; paper: string }) {
  const store = useStore();
  const feed = store.reader(paper);
  // Opening again picks up figures and notes that changed while it was closed.
  useEffect(() => { if (feed.state !== 'loading') void feed.load(); }, [feed]);

  const title = feed.page?.paper.title;
  useEffect(() => { if (title) document.title = `${title} · Outpost`; }, [title]);

  return (
    <section className="reader" aria-label={title ? `Reading ${title}` : 'Reader'}>
      {feed.page ? <Loaded key={paper} bot={bot} feed={feed} page={feed.page} /> : (
        <>
          <header className="reader-header">
            <BackButton bot={bot} />
          </header>
          {feed.state === 'failed' ? (
            <div className="reader-message" role="alert">
              <p>{feed.problem}</p>
              <p className="reader-actions"><button type="button" onClick={() => void feed.load()}>Try again</button></p>
            </div>
          ) : (
            <p className="reader-message hint delayed">Getting the paper's web version from arXiv.</p>
          )}
        </>
      )}
    </section>
  );
}

function BackButton({ bot }: { bot: Bot | null }) {
  const name = bot?.name ?? 'Papers';
  return (
    <button type="button" className="quiet reader-back" onClick={() => navigate(bot ? `/bots/${bot.id}` : '/papers')} aria-label={`Back to ${name}`}>
      <BackIcon /><span>{name}</span>
    </button>
  );
}

type Pane = 'notes' | 'code' | null;

function Loaded({ bot, feed, page }: { bot: Bot | null; feed: ReaderFeed; page: ReaderPage }) {
  const store = useStore();
  const status = usePaperStatus(page.paper.arxivId) ?? page.status;
  const [view, setView] = useState<'text' | 'pdf'>(page.paper.abstractOnly ? 'pdf' : 'text');
  const [draft, setDraft] = useState<DraftNote | null>(null);
  const [selected, setSelected] = useState<{ at: Selected | 'across'; top: number; left: number } | null>(null);
  const [lookup, setLookup] = useState<OpenLookup | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [codeOpen, setCodeOpen] = useState(() => remembered(CODE_OPEN));
  /** The pane shown over the paper on a narrow screen. */
  const [narrowPane, setNarrowPane] = useState<Pane>(null);
  const [copied, setCopied] = useState(false);
  const paperBox = useRef<HTMLDivElement>(null);

  const texts = useMemo(() => page.passages.map(passageText), [page.passages]);
  const headings = useMemo(() => page.passages.flatMap((passage, index) =>
    passage.kind === 'heading' && passage.depth <= 2 ? [{ index, title: passage.title, depth: passage.depth }] : []), [page.passages]);
  const notedSections = useMemo(() => new Set(feed.notes.flatMap((note) => {
    if (!note.place) return [];
    const heading = headings.findLast((one) => one.index <= note.place!.passage);
    return heading ? [heading.index] : [];
  })), [feed.notes, headings]);

  const marks = useMemo(() => {
    const byPassage = new Map<number, Mark[]>();
    const add = (passage: number, mark: Mark) => byPassage.set(passage, [...(byPassage.get(passage) ?? []), mark]);
    for (const note of feed.notes) if (note.place) add(note.place.passage, { ...note.place, noteId: note.id });
    if (draft) add(draft.passage, { start: draft.start, end: draft.end, noteId: null });
    return byPassage;
  }, [feed.notes, draft]);

  const scrollTo = useCallback((passage: number, noteId?: string) => {
    const box = paperBox.current;
    const target = (noteId && box?.querySelector(`[data-note="${CSS.escape(noteId)}"]`)) || box?.querySelector(`#passage-${passage}`);
    target?.scrollIntoView({ block: 'center' });
  }, []);

  function showNote(note: PlacedNote) {
    if (!note.place) return;
    setNarrowPane(null);
    if (view !== 'text') setView('text');
    setFlash(note.id);
    // Drawn after the switch to the text, if there was one.
    requestAnimationFrame(() => scrollTo(note.place!.passage, note.id));
  }
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(timer);
  }, [flash]);

  function checkSelection() {
    const box = paperBox.current;
    if (!box) return;
    const at = readSelection(box);
    if (!at) return setSelected(null);
    setLookup(null);
    const rect = getSelection()!.getRangeAt(0).getBoundingClientRect();
    setSelected({ at, top: Math.min(rect.bottom + 8, innerHeight - 56), left: Math.max(8, Math.min(rect.left, innerWidth - 300)) });
  }
  useEffect(() => {
    const cleared = () => { if (getSelection()?.isCollapsed) setSelected(null); };
    document.addEventListener('selectionchange', cleared);
    return () => document.removeEventListener('selectionchange', cleared);
  }, []);

  const closeLookup = useCallback((how?: 'clicked') => {
    setLookup(null);
    // A click on another control leaves the focus there.
    const active = document.activeElement;
    if (how === 'clicked' && active && active !== document.body && active !== paperBox.current) return;
    lookup?.mention.focus({ preventScroll: true });
  }, [lookup]);
  /** Figures loading above can also send a scroll event, and a late one can follow the focus. Neither moves the mention. */
  function scrolled() {
    setSelected(null);
    if (lookup && Math.abs(lookup.mention.getBoundingClientRect().top - lookup.rect.top) > 1) closeLookup();
  }
  /** Opens the card of the mention at `element`, or closes it if it is open. Returns false if there is no mention. */
  function toggleLookup(element: Element): boolean {
    const mention = element.closest<HTMLElement>('[data-mention]');
    if (!mention) return false;
    if (lookup?.mention === mention) closeLookup();
    else setLookup(openLookup(page, mention));
    return true;
  }

  const choice = selected && selected.at !== 'across' ? selected.at : null;
  const quote = choice ? texts[choice.passage]!.slice(choice.start, choice.end) : '';
  const quoteProblem = choice && quote.trim().length < NOTE_LIMITS.quoteMin
    ? 'Select a little more text.'
    : quote.length > NOTE_LIMITS.quoteMax ? `Select up to ${NOTE_LIMITS.quoteMax} characters.` : '';
  const line = choice ? quoteLine(page, quote.replace(/\s+/g, ' ').trim(), sectionOf(page.passages, choice.passage)) : '';

  function addNote() {
    if (!choice) return;
    setDraft({ ...choice, quote });
    setSelected(null);
    setNarrowPane('notes');
    getSelection()?.removeAllRanges();
  }
  function ask() {
    if (!bot) return;
    store.quoteInChat(bot.id, line);
    navigate(`/bots/${bot.id}`);
  }
  async function copy() {
    await navigator.clipboard.writeText(line).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }

  function toggleCode() {
    setCodeOpen((open) => { remember(CODE_OPEN, !open); return !open; });
  }

  const { paper } = page;
  const notesPane = (
    <NotesPane feed={feed} page={page} draft={draft} focused={focused} onFocus={setFocused} onShow={showNote}
      onOpenVersion={(version) => navigate(readerPath(bot?.id ?? null, paperId({ arxivId: paper.arxivId, version })))}
      onDraftDone={() => setDraft(null)} />
  );
  return (
    <>
      <header className="reader-header">
        <BackButton bot={bot} />
        <h1 className="reader-title" title={paper.title}>{paper.title}</h1>
        <span className="badge plain">v{paper.version}</span>
        {status && <StatusBadge notice={status.notice} />}
        <span className="reader-tools">
          {view === 'text' && headings.length > 1 && (
            <select className="section-menu" aria-label="Go to section" value=""
              onChange={(event) => { scrollTo(Number(event.target.value)); event.target.value = ''; }}>
              <option value="" disabled>Sections</option>
              {headings.map((heading) => <option key={heading.index} value={heading.index}>{heading.title}</option>)}
            </select>
          )}
          <span className="switch" role="group" aria-label="View">
            <button type="button" aria-pressed={view === 'text'} onClick={() => setView('text')}>Text</button>
            <button type="button" aria-pressed={view === 'pdf'} onClick={() => setView('pdf')}>Original PDF</button>
          </span>
          <a className="reader-arxiv" href={`https://arxiv.org/abs/${paperId(paper)}`} target="_blank" rel="noopener noreferrer">arXiv ↗</a>
          <span className="narrow-tabs">
            <button type="button" aria-expanded={narrowPane === 'notes'} onClick={() => setNarrowPane(narrowPane === 'notes' ? null : 'notes')}>
              Notes · {feed.notes.length}
            </button>
            <button type="button" aria-expanded={narrowPane === 'code'} onClick={() => setNarrowPane(narrowPane === 'code' ? null : 'code')}>Code</button>
          </span>
        </span>
      </header>
      <div className={`reader-body${narrowPane ? ` showing-${narrowPane}` : ''}`}>
        {view === 'text' && headings.length > 1 && (
          <nav className="reader-sections" aria-label="Sections">
            <ol>
              {headings.map((heading) => (
                <li key={heading.index} className={heading.depth > 1 ? 'subsection' : undefined}>
                  <button type="button" className="quiet" onClick={() => scrollTo(heading.index)}>
                    {heading.title}{notedSections.has(heading.index) && <span className="noted" aria-label="has notes" />}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        )}
        <div className="reader-paper" ref={paperBox} role="region" aria-label="Paper" tabIndex={0}
          onMouseUp={checkSelection} onKeyUp={checkSelection} onScroll={scrolled}
          onKeyDown={(event) => {
            if ((event.key === 'Enter' || event.key === ' ') && toggleLookup(event.target as Element)) event.preventDefault();
          }}
          onClick={(event) => {
            if (!getSelection()?.isCollapsed || toggleLookup(event.target as Element)) return;
            const note = (event.target as Element).closest<HTMLElement>('[data-note]')?.dataset.note;
            if (note) { setFocused(note); setNarrowPane('notes'); }
          }}>
          {view === 'pdf' ? <PdfView feed={feed} paper={paper} /> : (
            <article className="paper-text">
              {page.passages.map((passage, index) => (
                <PassageView key={index} passage={passage} index={index} marks={marks.get(index) ?? []} flash={flash}
                  targets={page.targets} figures={page.figures} figureUrl={feed.figureUrl} />
              ))}
              {paper.abstractOnly && (
                <p className="hint reader-note">Only the abstract can be read here. The original PDF has the full paper.</p>
              )}
            </article>
          )}
        </div>
        <aside className={`code-pane${codeOpen ? ' open' : ''}`} aria-label="Code">
          <button type="button" className="code-strip" aria-expanded={codeOpen} onClick={toggleCode}>Code</button>
          <div className="code-body">
            <h2>Code</h2>
            <p className="hint">No code linked to this paper yet.</p>
          </div>
        </aside>
        {notesPane}
      </div>
      {lookup && view === 'text' && <LookupCard lookup={lookup} figures={page.figures} figureUrl={feed.figureUrl} onClose={closeLookup} />}
      {selected && view === 'text' && (
        <div className="selection-bar" role="toolbar" aria-label="Selected text" style={{ top: selected.top, left: selected.left }}
          onMouseDown={(event) => event.preventDefault()}>
          {selected.at === 'across' ? <span>Select text within one paragraph.</span>
            : quoteProblem ? <span>{quoteProblem}</span> : (
              <>
                <button type="button" onClick={addNote}>+ Note</button>
                {bot && <button type="button" onClick={ask}>Ask {bot.name}</button>}
                <button type="button" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
              </>
            )}
        </div>
      )}
    </>
  );
}
