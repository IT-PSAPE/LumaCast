import { Suspense } from 'react';
import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { lazyAhead } from '../../../utils/lazy-ahead';
import { useAgentChat } from './agent-chat-context';

const LazyAgentChatPopupRoot = lazyAhead(() => import('./agent-chat-popup').then((module) => module.AgentChatPopup.Root));

/** Keep chat state eager while mounting the popup UI only when it is open. */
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
