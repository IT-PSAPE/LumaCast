import { lazy, Suspense } from 'react';
import { useCommandPalette } from '../contexts/command-palette-context';
import { AgentChatPopupGate } from '../features/agent';
import { SessionDialogGate, SessionNotices } from '../features/session';

const LazyCommandPalette = lazy(() =>
  import('./command-palette').then((module) => ({ default: module.CommandPalette })),
);

/** Load opt-in global overlays only after their existing providers open them. */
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
