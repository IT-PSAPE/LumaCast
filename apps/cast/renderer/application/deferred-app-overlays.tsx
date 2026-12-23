import { Suspense } from 'react';
import { useCommandPalette } from '../contexts/command-palette-context';
import { AgentChatPopupGate } from '../features/agent';
import { SessionDialogGate, SessionNotices } from '../features/session';
import { lazyAhead } from '../utils/lazy-ahead';

const LazyCommandPalette = lazyAhead(() => import('./command-palette').then((module) => module.CommandPalette));

/** Mount opt-in global overlays only after their existing providers open them. */
export function DeferredAppOverlays() {
  const { isOpen: commandPaletteOpen } = useCommandPalette();

  return (
    <>
      {commandPaletteOpen ? (
        <Suspense fallback={null}>
          <LazyCommandPalette />
        </Suspense>
      ) : null}
      <SessionDialogGate />
      <SessionNotices />
      <AgentChatPopupGate />
    </>
  );
}
