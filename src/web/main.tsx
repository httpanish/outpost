import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { store } from './store.ts';

store.connect();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
