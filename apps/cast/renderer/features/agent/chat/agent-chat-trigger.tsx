import { ChatCircleDots, ShieldWarning } from '@phosphor-icons/react';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Button, Spinner, cn } from '@lumacast/ui';
import { getQueue, subscribe, waitingThreadId } from '../permission-queue';
import { useAgentChat } from './agent-chat-context';

// The status-bar button that opens the chat (`agent-chat-popup.tsx`). Its label
// is its state, so there is no badge to decode. It is mounted in every mode and
// before a project has loaded, so it must not read the snapshot.
//
// Focus: when the pop-up closes while focus has nowhere to stay, it returns here.

type TriggerState = 'resting' | 'open' | 'working' | 'needs-approval' | 'done';

const LABELS: Record<TriggerState, { text: string; name: string }> = {
  resting: { text: 'Assistant', name: 'Assistant' },
  open: { text: 'Assistant', name: 'Assistant' },
  working: { text: 'Working…', name: 'Assistant, working' },
  'needs-approval': { text: 'Needs Approval', name: 'Assistant, needs approval' },
  done: { text: 'Done', name: 'Assistant, done' },
};

export function AgentChatTrigger() {
  const { state, actions } = useAgentChat();
  const waiting = waitingThreadId(useSyncExternalStore(subscribe, getQueue));
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(state.open);

  useEffect(() => {
    const closed = wasOpen.current && !state.open;
    wasOpen.current = state.open;
    if (!closed) return;
    const active = document.activeElement;
    if (!active || active === document.body) buttonRef.current?.focus();
  }, [state.open]);

  const inSight = state.open && state.view === 'transcript' && state.threadId === waiting;
  const current: TriggerState = waiting !== null && !inSight ? 'needs-approval'
    : state.open ? 'open'
    : state.hasActiveRun ? 'working'
    : state.doneThreadId !== null ? 'done'
    : 'resting';

  return (
    <>
      <Button
        ref={buttonRef}
        size="md"
        label={LABELS[current].name}
        pressed={state.open}
        aria-expanded={state.open}
        aria-busy={current === 'working' || undefined}
        onClick={actions.toggle}
        className={cn(
          'flex-none',
          current === 'working' && 'bg-brand-soft text-brand hover:bg-brand-soft-hover',
          current === 'needs-approval' && 'bg-warning-soft text-warning hover:bg-warning-soft-hover',
          current === 'done' && 'bg-success-soft text-success hover:bg-success-soft',
        )}
      >
        {current === 'working' ? <Spinner size="sm" />
          : current === 'needs-approval' ? <ShieldWarning aria-hidden="true" className="size-icon-sm" />
          : <ChatCircleDots aria-hidden="true" className="size-icon-sm" />}
        {LABELS[current].text}
      </Button>
      <span role="status" className="sr-only">{current === 'needs-approval' ? 'The assistant needs your approval' : ''}</span>
    </>
  );
}
