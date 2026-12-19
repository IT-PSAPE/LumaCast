import { lazy, Suspense } from 'react';
import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { useAgentChat } from './agent-chat-context';

const LazyAgentChatPopupRoot = lazy(() =>
  import('./agent-chat-popup').then((module) => ({ default: module.AgentChatPopup.Root })),
);

/** Keep chat state eager while loading the popup UI only when it is open. */
export function AgentChatPopupGate() {
  const { state: { open } } = useAgentChat();

  return (
    <PanelErrorBoundary region="Chat">
      {open ? (
        <Suspense fallback={null}>
          <LazyAgentChatPopupRoot />
        </Suspense>
      ) : null}
    </PanelErrorBoundary>
  );
}
