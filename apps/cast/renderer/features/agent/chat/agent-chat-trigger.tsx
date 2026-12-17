import { Sparkle } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import { Button, Tooltip } from '@lumacast/ui';
import { useAgentChat } from './agent-chat-context';

// The top-bar entry point for the chat popup (`agent-chat-popup.tsx`).
// Kept as its own file because it is the one part of this feature another
// feature (the app shell, which hands it to `workbench/app-toolbar.tsx`) imports directly.
//
// Focus: when the popup closes while focus has nowhere to stay (Escape or the
// popup's own close button unmounts the focused element), it returns here.
export function AgentChatTrigger() {
  const { state, actions } = useAgentChat();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(state.open);

  useEffect(() => {
    const closed = wasOpen.current && !state.open;
    wasOpen.current = state.open;
    if (!closed) return;
    const active = document.activeElement;
    if (!active || active === document.body) buttonRef.current?.focus();
  }, [state.open]);

  return (
    <Tooltip content="Assistant" side="bottom">
      <Button.Icon
        ref={buttonRef}
        variant="ghost"
        size="sm"
        label="Assistant"
        pressed={state.open}
        aria-busy={state.hasActiveRun || undefined}
        onClick={actions.toggle}
      >
        <Sparkle className="size-icon-sm" aria-hidden="true" />
        {state.hasActiveRun ? <span className="absolute right-1 top-1 size-1.5 rounded-full bg-brand animate-pulse" aria-hidden="true" /> : null}
      </Button.Icon>
    </Tooltip>
  );
}
