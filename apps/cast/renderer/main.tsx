import React from 'react';
import { createRoot } from 'react-dom/client';
import { migrateLegacyRecastStorage, removeOrphanedLegacyStorage } from './utils/migrate-legacy-storage';
import { installShortcutPreflight } from './application/shortcut-preflight';
import './theme.css';

async function start() {
  const root = createRoot(document.getElementById('root')!);
  if (new URLSearchParams(location.search).get('view') === 'ndi-output') {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.getElementById('root')!.style.background = 'transparent';
    document.body.style.margin = '0';
    document.body.style.overflow = 'hidden';
    const { NdiGpuView } = await import('./output/ndi-gpu-view');
    root.render(<NdiGpuView />);
    return;
  }
  installShortcutPreflight();
  migrateLegacyRecastStorage();
  removeOrphanedLegacyStorage();
  const [{ App }, { DuotoneIcons }] = await Promise.all([import('./App'), import('@lumacast/ui')]);
  root.render(<React.StrictMode><DuotoneIcons><App /></DuotoneIcons></React.StrictMode>);
}
window.addEventListener('error', (event) => console.error('[Global error]', event.error));
window.addEventListener('unhandledrejection', (event) => console.error('[Unhandled rejection]', event.reason));
void start();
