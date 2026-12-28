import { useEffect, useRef, useState } from 'react';
import { ARXIV_NUMBER, authorList, type Bot, type FoundPaper } from '../shared/types.ts';
import { isWarning, StatusBadge } from './status-badge.tsx';
import { useStore } from './store.ts';

/** An address, or a paper number such as 2405.20233 or math/0211159. Anything else is searched for. */
const LINK = new RegExp(String.raw`:\/\/|\barxiv\.org\b|^(arxiv:\s*)?${ARXIV_NUMBER}(v\d+)?$`, 'i');

export function AddPaper({ bot, onAdded, onClose }: { bot: Bot; onAdded: () => void; onClose: () => void }) {
  const store = useStore();
  const [text, setText] = useState('');
  const [searching, setSearching] = useState(false);
  /** The link or arXiv number being added. */
  const [adding, setAdding] = useState<string | null>(null);
  const [found, setFound] = useState<{ query: string; papers: FoundPaper[] } | null>(null);
  const [problem, setProblem] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const open = useRef(true);
  const closing = useRef(new AbortController());
  useEffect(() => {
    open.current = true;
    closing.current = new AbortController();
    field.current!.focus();
    return () => { open.current = false; closing.current.abort(); };
  }, []);

  const query = text.trim();
  const isLink = LINK.test(query);
  const busy = searching || adding !== null;

  /** Returns false if it failed. The download continues if this form is closed. */
  async function add(link: string): Promise<boolean> {
    setAdding(link);
    setProblem('');
    try {
      await store.addPaper(bot.id, link);
      if (open.current) onAdded();
      return true;
    } catch (error) {
      if (open.current) setProblem((error as Error).message);
      else store.setPaperProblem(bot.id, (error as Error).message);
      return false;
    } finally {
      setAdding(null);
    }
  }

  async function search() {
    setSearching(true);
    setProblem('');
    setFound(null);
    try {
      setFound({ query, papers: await store.searchPapers(bot.id, query, closing.current.signal) });
    } catch (error) {
      setProblem((error as Error).message);
    }
    setSearching(false);
  }

  async function submit() {
    if (busy || !query) return;
    if (!isLink) return search();
    if (await add(query) && open.current) onClose();
  }

  // The bot can add papers too, and older cards may not be loaded.
  const cards = new Set(store.feed(bot.id).messages.flatMap(({ parts }) => parts.flatMap((part) => (part.type === 'paper' ? [part.paper.arxivId] : []))));
  const inChat = (paper: FoundPaper) => paper.added || cards.has(paper.arxivId);

  return (
    <form className="add-paper" onSubmit={(event) => { event.preventDefault(); void submit(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}>
      <div className="add-paper-row">
        <input ref={field} type="text" aria-label="arXiv link or search words" placeholder="arXiv link or search words"
          value={text} readOnly={busy} onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="primary" disabled={busy || !query}>{isLink || !query ? 'Add' : 'Search'}</button>
        <button type="button" onClick={onClose}>{adding ? 'Hide' : found ? 'Close' : 'Cancel'}</button>
      </div>
      {adding && <p className="hint" role="status">Getting the paper from arXiv. This can take several seconds.</p>}
      {searching && <p className="hint" role="status">Searching arXiv papers.</p>}
      {problem && <p className="problem" role="alert">{problem}</p>}
      {found?.papers.length === 0 && (
        <p className="hint" role="status">No arXiv papers match "{found.query}". Try fewer or different words.</p>
      )}
      {found && found.papers.length > 0 && (
        <ul className="found-papers" aria-label="Search results">
          {found.papers.map((paper) => (
            <li key={paper.arxivId}>
              <div className="found-paper">
                <h3>{paper.title}</h3>
                <p className="hint">
                  {authorList(paper.authors)}{paper.authors.length > 0 && ' · '}{paper.year} · {paper.citations.toLocaleString('en')}{' '}
                  {paper.citations === 1 ? 'citation' : 'citations'} ·{' '}
                  <a href={`https://arxiv.org/abs/${paper.arxivId}`} target="_blank" rel="noopener noreferrer">arXiv {paper.arxivId} ↗</a>
                </p>
                {isWarning(paper.notice) && <StatusBadge notice={paper.notice} />}
                {paper.abstract && <p className="found-abstract">{paper.abstract}</p>}
              </div>
              {/* Not `disabled`, which would drop keyboard focus after adding. */}
              <button type="button" aria-label={inChat(paper) ? undefined : `Add ${paper.title}`}
                aria-disabled={inChat(paper) || busy} onClick={() => { if (!inChat(paper) && !busy) void add(paper.arxivId); }}>
                {inChat(paper) ? 'Added' : adding === paper.arxivId ? 'Adding' : 'Add'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
