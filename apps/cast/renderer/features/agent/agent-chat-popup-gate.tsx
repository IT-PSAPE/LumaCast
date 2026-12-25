import { Suspense } from 'react';
import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { loadAgentChatPopup, useAgentChat } from '@lumacast/agent-chat';
import { lazyAhead } from '../../utils/lazy-ahead';

const LazyAgentChatPopupRoot = lazyAhead(loadAgentChatPopup);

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
