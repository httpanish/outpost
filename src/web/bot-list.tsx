import { useState } from 'react';
import { Character } from './character.tsx';
import { newestFirst, preview, shortTime } from './format.ts';
import { PlusIcon, SearchIcon } from './icons.tsx';
import { navigate } from './route.ts';
import { useStore } from './store.ts';

export function BotList({ selected, onCreate }: { selected: string | null; onCreate: () => void }) {
  const { bots } = useStore();
  const [search, setSearch] = useState('');
  const wanted = search.trim().toLowerCase();
  const shown = newestFirst(bots ?? []).filter((bot) => `${bot.name}\n${bot.role}`.toLowerCase().includes(wanted));

  return (
    <section className="bot-list" aria-label="Bots">
      <div className="list-top">
        <label className="search">
          <SearchIcon />
          <input type="search" placeholder="Search" aria-label="Search bots" value={search}
            onChange={(event) => setSearch(event.target.value)} />
        </label>
        <button type="button" className="round" aria-label="New bot" title="New bot" onClick={onCreate}><PlusIcon /></button>
      </div>
      {bots?.length === 0 && (
        <div className="empty">
          <p>You have no bots.</p>
          <button type="button" className="primary" onClick={onCreate}>Create a bot</button>
        </div>
      )}
      {bots && bots.length > 0 && shown.length === 0 && (
        <div className="empty">
          <p>No bots match “{search.trim()}”.</p>
          <button type="button" onClick={() => setSearch('')}>Clear search</button>
        </div>
      )}
      <ul>
        {shown.map((bot) => (
          <li key={bot.id}>
            <a href={`/bots/${bot.id}`} className="bot-row" aria-current={bot.id === selected ? 'page' : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.preventDefault();
                navigate(`/bots/${bot.id}`);
              }}>
              <Character shape={bot.shape} colour={bot.colour} size="large" />
              <span className="bot-row-text">
                <span className="bot-row-top">
                  <span className="bot-name">{bot.name}</span>
                  {bot.role && <span className="role">{bot.role}</span>}
                  {bot.lastMessage && <time>{shortTime(bot.lastMessage.at)}</time>}
                </span>
                <span className="bot-preview">{preview(bot)}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
