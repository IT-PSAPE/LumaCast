import React from 'react';
import { createRoot } from 'react-dom/client';
import { migrateLegacyRecastStorage, migrateLegacyStreamStorage, removeOrphanedLegacyStorage } from './utils/migrate-legacy-storage';
import { installShortcutPreflight } from './application/shortcut-preflight';
import { installSelectionRelease } from './application/selection-release';
import { advanceLoadingScreen, dismissLoadingScreen } from './runtime/loading-screen';
import { keepRefreshSteady } from './runtime/steady-refresh';

// A start that hangs must not leave anyone behind the loading screen. The app under it says what it is waiting for.
const LOADING_SCREEN_LIMIT_MS = 10_000;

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
  setTimeout(dismissLoadingScreen, LOADING_SCREEN_LIMIT_MS);
  keepRefreshSteady();
  installShortcutPreflight();
  installSelectionRelease();
  migrateLegacyRecastStorage();
  migrateLegacyStreamStorage();
  removeOrphanedLegacyStorage();
  const [{ App }, { DuotoneIcons }] = await Promise.all([import('./App'), import('@lumacast/ui')]);
  advanceLoadingScreen();
  root.render(<React.StrictMode><DuotoneIcons><App /></DuotoneIcons></React.StrictMode>);
}
window.addEventListener('error', (event) => console.error('[Global error]', event.error));
window.addEventListener('unhandledrejection', (event) => console.error('[Unhandled rejection]', event.reason));
start().catch((error: unknown) => {
  console.error('[Renderer start]', error);
  dismissLoadingScreen();
});
