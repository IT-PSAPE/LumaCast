import { Sparkle } from '@phosphor-icons/react';
import { Button } from '@lumacast/ui';
import { useAgentChat } from './agent-chat-context';

// The status-bar entry point for the chat popup (`agent-chat-popup.tsx`).
// Kept as its own file because it is the one part of this feature another
// feature (`workbench/status-bar.tsx`) imports directly.
export function AgentChatTrigger() {
  const { state, actions } = useAgentChat();

  return (
    <Button variant="ghost" size="sm" pressed={state.open} onClick={actions.toggle}>
      <Sparkle className="size-icon-xs" />
      <span>Assistant</span>
      {state.hasActiveRun ? <span className="size-1.5 shrink-0 rounded-full bg-brand animate-pulse" aria-hidden="true" /> : null}
    </Button>
  );
}
