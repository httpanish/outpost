import { useSyncExternalStore } from 'react';

export type Route =
  | { page: 'home' }
  | { page: 'settings' }
  | { page: 'bot'; id: string }
  | { page: 'papers' }
  /** `paper` is the version read, as `paperId` writes it. `id` is the bot it was opened from, or null from the Papers page. */
  | { page: 'reader'; id: string | null; paper: string };

/** Older arXiv numbers hold a slash, so it is encoded. */
export const readerPath = (botId: string | null, paper: string) =>
  `${botId ? `/bots/${botId}` : ''}/papers/${encodeURIComponent(paper)}`;

const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
window.addEventListener('popstate', notify);

export function navigate(path: string, { replace = false } = {}): void {
  if (path === location.pathname) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  notify();
}

export function useRoute(): Route {
  const path = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => void listeners.delete(listener); },
    () => location.pathname,
  );
  if (path === '/settings') return { page: 'settings' };
  if (path === '/papers') return { page: 'papers' };
  const reader = /^(?:\/bots\/([\w-]+))?\/papers\/([^/]+)$/.exec(path);
  if (reader) {
    try {
      return { page: 'reader', id: reader[1] ?? null, paper: decodeURIComponent(reader[2]!) };
    } catch {
      return { page: 'home' };
    }
  }
  const id = /^\/bots\/([\w-]+)$/.exec(path)?.[1];
  return id ? { page: 'bot', id } : { page: 'home' };
}
