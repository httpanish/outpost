import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { messageText, type Bot } from '../shared/types.ts';
import { Character } from './character.tsx';
import { Composer } from './composer.tsx';
import { BackIcon, DownIcon } from './icons.tsx';
import { BotMessage, UserMessage } from './message.tsx';
import { ModelOptions } from './model-options.tsx';
import { navigate } from './route.ts';
import { useStore } from './store.ts';

const NEAR_BOTTOM = 60;
const NEAR_TOP = 200;

const nearBottom = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM;

export function Chat({ bot, onSettings }: { bot: Bot; onSettings: () => void }) {
  const store = useStore();
  const feed = store.feed(bot.id);
  const { messages } = feed;
  const scroller = useRef<HTMLDivElement>(null);
  // Coming back from the reader returns to the same place.
  const [saved] = useState(() => store.chatPlaces.get(bot.id));
  const following = useRef(saved?.following ?? true);
  const lastTop = useRef(0);
  const loadingOlder = useRef(false);
  const [atBottom, setAtBottom] = useState(true);
  const [problem, setProblem] = useState('');

  useEffect(() => store.reopen(bot.id), [store, bot.id]);
  useLayoutEffect(() => {
    const box = scroller.current!;
    if (saved && !saved.following) box.scrollTop = saved.top;
    return () => void store.chatPlaces.set(bot.id, { top: box.scrollTop, following: following.current });
  }, [store, bot.id, saved]);

  // Keep the view still when older messages appear above it.
  const firstId = messages[0]?.id;
  const previous = useRef({ firstId, height: 0 });
  useLayoutEffect(() => {
    const box = scroller.current!;
    if (following.current) box.scrollTop = box.scrollHeight;
    else if (previous.current.firstId !== firstId) box.scrollTop += box.scrollHeight - previous.current.height;
    previous.current = { firstId, height: box.scrollHeight };
    setAtBottom(following.current || nearBottom(box));
  });

  // A card changes height without drawing the chat again, so record where that leaves the view.
  const stepsToggled = useCallback(() => {
    const box = scroller.current!;
    previous.current.height = box.scrollHeight;
    following.current = nearBottom(box);
    setAtBottom(following.current);
  }, []);

  function toBottom() {
    following.current = true;
    setAtBottom(true);
    scroller.current!.scrollTop = scroller.current!.scrollHeight;
  }

  function scrolled() {
    const box = scroller.current!;
    const near = nearBottom(box);
    // When a card folds, the shorter chat can push the view up to its end. Only moving down starts following.
    following.current = near && (following.current || box.scrollTop > lastTop.current);
    lastTop.current = box.scrollTop;
    setAtBottom(near);
    if (box.scrollTop < NEAR_TOP && feed.hasMore && !loadingOlder.current) {
      loadingOlder.current = true;
      feed.loadOlder().catch(() => {}).finally(() => { loadingOlder.current = false; });
    }
  }

  async function changeModel(model: string) {
    setProblem('');
    await store.saveBot(bot.id, { model }).catch((error: Error) => setProblem(error.message));
  }

  const lastReply = messages.findLast((message) => message.sender === 'bot')?.id;
  return (
    <section className="chat" aria-label={`Chat with ${bot.name}`}>
      <header className="chat-header">
        <button type="button" className="quiet back" aria-label="Back to bots" onClick={() => navigate('/')}><BackIcon /></button>
        <button type="button" className="chat-title" onClick={onSettings} title="Bot settings">
          <Character shape={bot.shape} colour={bot.colour} size="small" />
          <span className="bot-name">{bot.name}</span>
          {bot.role && <span className="chat-role">{bot.role}</span>}
        </button>
        <span className="model-menu">
          {bot.replying && <span id="model-hint" className="hint">Changes apply to the next message</span>}
          <select aria-label="Model" aria-describedby={bot.replying ? 'model-hint' : undefined} value={bot.model}
            onChange={(event) => void changeModel(event.target.value)}>
            <ModelOptions current={bot.model} />
          </select>
        </span>
      </header>
      {problem && <p className="problem banner" role="alert">{problem}</p>}
      <div className="scroller" ref={scroller} onScroll={scrolled} tabIndex={0} role="region" aria-label="Messages">
        {feed.state === 'failed' && (
          <div className="empty">
            <p>Couldn't load this chat.</p>
            <button type="button" onClick={() => void feed.load()}>Try again</button>
          </div>
        )}
        {feed.state === 'ready' && messages.length === 0 && (
          <div className="empty">
            <Character shape={bot.shape} colour={bot.colour} size="large" />
            <p>Send {bot.name} a message to begin. Paste an arXiv link to talk about a paper.</p>
          </div>
        )}
        <ol className="messages">
          {messages.map((message) =>
            message.sender === 'user' ? (
              <UserMessage key={message.id} message={message} botId={bot.id} />
            ) : (
              <BotMessage key={message.id} message={message} botId={bot.id} canRetry={message.id === lastReply} onToggleSteps={stepsToggled} name={bot.name} shape={bot.shape} colour={bot.colour} />
            ),
          )}
        </ol>
      </div>
      <div className="chat-bottom">
        {!atBottom && (
          <button type="button" className="jump" onClick={toBottom}><DownIcon /> Jump to latest</button>
        )}
        <Composer bot={bot} onSent={toBottom} />
      </div>
      <Announcer bot={bot} />
    </section>
  );
}

/** Reads out a finished reply once, rather than every word as it arrives. */
function Announcer({ bot }: { bot: Bot }) {
  const last = useStore().feed(bot.id).messages.findLast((message) => message.sender === 'bot');
  const watching = useRef<string | null>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    if (!last) return;
    if (last.status === 'streaming') {
      watching.current = last.id;
    } else if (watching.current === last.id) {
      watching.current = null;
      setText(`${bot.name}: ${messageText(last.parts) || last.error?.message || 'No reply'}`);
    }
  }, [last, bot.name]);
  return <div className="hidden" role="status">{text}</div>;
}
