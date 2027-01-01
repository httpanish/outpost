import { useEffect, useState } from 'react';
import { paperId, type PaperCard } from '../shared/types.ts';
import type { ReaderFeed } from './reader-data.ts';
import { Spinner } from './steps.tsx';

type State = 'downloading' | 'ready' | { problem: string; final: boolean };

/** Fixed wording for each refusal, so nothing from the server's log reaches the screen. */
const FINAL: Record<string, string> = {
  pdf_too_large: 'This PDF is too large to keep.',
  no_pdf: 'arXiv has no PDF for this version.',
};

/** The original PDF, kept on this computer and shown in the browser's own viewer. */
export function PdfView({ feed, paper }: { feed: ReaderFeed; paper: PaperCard }) {
  const [state, setState] = useState<State>('downloading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setState('downloading');
    feed.preparePdf().then(
      () => { if (current) setState('ready'); },
      (error: Error & { code?: string }) => {
        const final = error.code === undefined ? undefined : FINAL[error.code];
        if (current) setState({ problem: final ?? "Outpost can't get the PDF from arXiv right now.", final: final !== undefined });
      },
    );
    return () => { current = false; };
  }, [feed, attempt]);

  const arxiv = <a href={`https://arxiv.org/pdf/${paperId(paper)}`} target="_blank" rel="noopener noreferrer">Open on arXiv ↗</a>;
  if (state === 'downloading') return <p className="reader-message thinking"><Spinner />Downloading the PDF from arXiv.</p>;
  if (state !== 'ready') {
    return (
      <div className="reader-message" role="alert">
        <p>{state.problem}</p>
        <p className="reader-actions">
          {!state.final && <button type="button" onClick={() => setAttempt((count) => count + 1)}>Try again</button>}
          {arxiv}
        </p>
      </div>
    );
  }
  return (
    <div className="pdf-view">
      <p className="pdf-links hint">
        <a href={feed.pdfUrl()} target="_blank" rel="noopener">Open in new tab</a>
        {arxiv}
      </p>
      <iframe className="pdf-frame" src={feed.pdfUrl()} title="Original PDF" />
    </div>
  );
}
