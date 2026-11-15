import { lazy, Suspense } from 'react';
import { PanelErrorBoundary } from '../components/feedback/panel-error-boundary';
import { useCommandPalette } from '../contexts/command-palette-context';
import { useAgentChat } from '../features/agent/chat/agent-chat-context';

const LazyCommandPalette = lazy(() =>
  import('./command-palette').then((module) => ({ default: module.CommandPalette })),
);

const LazyAgentChatPopupRoot = lazy(() =>
  import('../features/agent/chat/agent-chat-popup').then((module) => ({ default: module.AgentChatPopup.Root })),
);

/** Load opt-in global overlays only after their existing providers open them. */
export function DeferredAppOverlays() {
  const { isOpen: commandPaletteOpen } = useCommandPalette();
  const { state: { open: agentChatOpen } } = useAgentChat();

  return (
    <>
      {commandPaletteOpen ? (
        <Suspense fallback={null}>
          <LazyCommandPalette />
        </Suspense>
      ) : null}
      <PanelErrorBoundary region="Chat">
        {agentChatOpen ? (
          <Suspense fallback={null}>
            <LazyAgentChatPopupRoot />
          </Suspense>
        ) : null}
      </PanelErrorBoundary>
    </>
  );
}
