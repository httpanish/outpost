import { useLayoutEffect, useRef, useState } from 'react';
import { LIMITS, type Bot } from '../shared/types.ts';
import { setupProblem } from './format.ts';
import { SendIcon, StopIcon } from './icons.tsx';
import { navigate } from './route.ts';
import { useStore } from './store.ts';

export function Composer({ bot, onSent }: { bot: Bot; onSent: () => void }) {
  const store = useStore();
  const text = store.drafts.get(bot.id)?.text ?? '';
  const box = useRef<HTMLTextAreaElement>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState('');

  // CSS limits the height to eight lines.
  useLayoutEffect(() => {
    box.current!.style.height = 'auto';
    box.current!.style.height = `${box.current!.scrollHeight}px`;
  }, [text]);

  async function act(work: () => Promise<void>) {
    setProblem('');
    await work().catch((error: Error) => setProblem(error.message));
  }

  async function send() {
    if (sending || bot.replying || !text.trim()) return;
    setSending(true);
    await act(async () => { await store.send(bot.id); onSent(); });
    setSending(false);
  }

  const setup = setupProblem(store.status);

  return (
    <div className="composer-area">
      {setup && (
        <p className="problem">{setup} <button type="button" className="link" onClick={() => navigate('/settings')}>Open Settings</button></p>
      )}
      {problem && <p className="problem" role="alert">{problem}</p>}
      <form className="composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea ref={box} rows={1} autoFocus value={text} maxLength={LIMITS.message}
          placeholder={`Message ${bot.name}`} aria-label={`Message ${bot.name}`}
          onChange={(event) => store.setDraft(bot.id, event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }} />
        {bot.replying ? (
          <button type="button" className="round" aria-label="Stop" title="Stop"
            onClick={() => { box.current!.focus(); void act(() => store.stop(bot.id)); }}><StopIcon /></button>
        ) : (
          <button type="submit" className="round" aria-label="Send" title="Send" disabled={sending || !text.trim()}><SendIcon /></button>
        )}
      </form>
    </div>
  );
}
