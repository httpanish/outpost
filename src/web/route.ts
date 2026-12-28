import { useSyncExternalStore } from 'react';

export type Route = { page: 'home' } | { page: 'settings' } | { page: 'bot'; id: string };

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
  const id = /^\/bots\/([\w-]+)$/.exec(path)?.[1];
  return id ? { page: 'bot', id } : { page: 'home' };
}
