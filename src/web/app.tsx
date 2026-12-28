import { useEffect, useState } from 'react';
import { BotList } from './bot-list.tsx';
import { BotPanel } from './bot-panel.tsx';
import { Chat } from './chat.tsx';
import { newestFirst } from './format.ts';
import { BotIcon, SettingsIcon } from './icons.tsx';
import { navigate, useRoute } from './route.ts';
import { Reader } from './reader.tsx';
import { Settings } from './settings.tsx';
import { useStore } from './store.ts';

/** Matches the width in styles.css. */
const WIDE = '(min-width: 760px)';

export function App() {
  const { bots, connected } = useStore();
  const route = useRoute();
  const [panel, setPanel] = useState<{ botId: string | null } | null>(null);

  const bot = route.page === 'bot' || route.page === 'reader' ? bots?.find((one) => one.id === route.id) : undefined;
  const missing = (route.page === 'bot' || route.page === 'reader') && bots !== null && !bot;
  const latest = bots ? newestFirst(bots)[0]?.id : undefined;
  useEffect(() => {
    if (missing) navigate('/', { replace: true });
    // There is room for a chat beside the list, so open the latest one.
    else if (route.page === 'home' && latest && matchMedia(WIDE).matches) navigate(`/bots/${latest}`, { replace: true });
  }, [missing, route.page, latest]);

  const name = bot?.name;
  const reading = route.page === 'reader';
  useEffect(() => { if (!reading) document.title = name ? `${name} · Outpost` : 'Outpost'; }, [name, reading]);

  const edited = panel?.botId ? bots?.find((one) => one.id === panel.botId) : null;
  return (
    <div className={`app ${route.page === 'home' ? 'showing-list' : 'showing-main'}`}>
      <nav className="rail" aria-label="Main">
        <button type="button" aria-label="Bots" title="Bots" aria-current={route.page !== 'settings' ? 'page' : undefined}
          onClick={() => navigate('/')}><BotIcon /></button>
        <button type="button" aria-label="Settings" title="Settings" aria-current={route.page === 'settings' ? 'page' : undefined}
          onClick={() => navigate('/settings')}><SettingsIcon /></button>
      </nav>
      <div className="frame">
        {route.page === 'reader' ? (
          <main>{bot && <Reader key={route.paper} bot={bot} paper={route.paper} />}</main>
        ) : (
          <>
            <BotList selected={bot?.id ?? null} onCreate={() => setPanel({ botId: null })} />
            <main>
              {route.page === 'settings' && <Settings />}
              {bot && <Chat key={bot.id} bot={bot} onSettings={() => setPanel({ botId: bot.id })} />}
            </main>
          </>
        )}
      </div>
      {!connected && <p className="reconnecting" role="status">Reconnecting…</p>}
      {panel && (edited || panel.botId === null) && (
        <BotPanel key={panel.botId ?? 'new'} bot={edited ?? null} onClose={() => setPanel(null)} />
      )}
    </div>
  );
}
