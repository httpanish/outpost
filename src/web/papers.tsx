import { useEffect } from 'react';
import type { SavedPaper } from '../shared/reader.ts';
import { paperId } from '../shared/types.ts';
import { BackIcon } from './icons.tsx';
import { navigate, readerPath } from './route.ts';
import { useStore } from './store.ts';

/** Every saved paper, so notes stay reachable after their chats are gone. */
export function Papers() {
  const store = useStore();
  const { savedPapers: papers, savedPapersFailed: failed } = store;
  useEffect(() => { void store.loadPapers(); }, [store]);

  return (
    <section className="papers" aria-label="Papers">
      <header className="chat-header">
        <button type="button" className="quiet back" aria-label="Back to bots" onClick={() => navigate('/')}><BackIcon /></button>
        <h1>Papers</h1>
      </header>
      <div className="papers-body">
        {papers === null ? (
          failed ? (
            <div role="alert">
              <p>Couldn't load your papers.</p>
              <button type="button" onClick={() => void store.loadPapers()}>Try again</button>
            </div>
          ) : <p className="hint delayed">Loading your papers.</p>
        ) : papers.length === 0 ? (
          <p className="hint">No papers yet. Add an arXiv link in a chat, and it shows here.</p>
        ) : (
          <ul className="paper-list">
            {papers.map((paper) => <PaperRow key={paper.arxivId} paper={paper} />)}
          </ul>
        )}
      </div>
    </section>
  );
}

function PaperRow({ paper }: { paper: SavedPaper }) {
  const id = paperId(paper);
  return (
    <li>
      <button type="button" className="paper-row" onClick={() => navigate(readerPath(null, id))}>
        <span className="paper-row-title">{paper.title}</span>
        <span className="paper-row-meta">
          <span>arXiv {id}</span>
          <span>{paper.bots.length ? paper.bots.map((bot) => bot.name).join(', ') : 'In no chat'}</span>
          {paper.notes > 0 && <span className="paper-row-notes">{paper.notes === 1 ? '1 note' : `${paper.notes} notes`}</span>}
        </span>
      </button>
    </li>
  );
}
