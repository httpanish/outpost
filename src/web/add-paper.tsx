import { useEffect, useRef, useState } from 'react';
import type { Bot } from '../shared/types.ts';
import { store } from './store.ts';

export function AddPaper({ bot, onAdded, onClose }: { bot: Bot; onAdded: () => void; onClose: () => void }) {
  const [link, setLink] = useState('');
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const open = useRef(true);
  useEffect(() => { open.current = true; field.current!.focus(); return () => { open.current = false; }; }, []);

  async function add() {
    if (adding || !link.trim()) return;
    setAdding(true);
    setProblem('');
    try {
      await store.addPaper(bot.id, link);
      if (open.current) onAdded();
    } catch (error) {
      if (!open.current) return store.setPaperProblem(bot.id, (error as Error).message);
      setProblem((error as Error).message);
      setAdding(false);
    }
  }

  return (
    <form className="add-paper" onSubmit={(event) => { event.preventDefault(); void add(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}>
      <div className="add-paper-row">
        <input ref={field} type="text" inputMode="url" aria-label="arXiv link" placeholder="https://arxiv.org/abs/…"
          value={link} readOnly={adding} onChange={(event) => setLink(event.target.value)} />
        <button type="submit" className="primary" disabled={adding || !link.trim()}>Add</button>
        <button type="button" onClick={onClose}>{adding ? 'Hide' : 'Cancel'}</button>
      </div>
      {adding && <p className="hint" role="status">Getting the paper from arXiv. This can take several seconds.</p>}
      {problem && <p className="problem" role="alert">{problem}</p>}
    </form>
  );
}
