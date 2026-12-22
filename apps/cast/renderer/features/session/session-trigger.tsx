import { UsersThree } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import type { SessionState } from '@lumacast/protocol';
import { Button, Spinner, cn } from '@lumacast/ui';
import { useSessionStore } from '../../contexts/session/session-store';
import { useSessionDialog } from '../../contexts/session-dialog-context';
import { onlineCount, operatorCount, pendingAnswers } from './session-text';

interface TriggerView {
  text: string;
  tone: 'resting' | 'busy' | 'waiting';
}

function triggerView(session: SessionState): TriggerView {
  if (session.phase === 'off') return { text: 'Session', tone: 'resting' };
  if (session.phase === 'joining') return { text: 'Joining…', tone: 'busy' };
  if (session.connection === 'reconnecting') return { text: 'Reconnecting…', tone: 'busy' };
  if (session.connection === 'taking-over') return { text: 'Taking Over…', tone: 'busy' };
  const { joins, roles } = pendingAnswers(session);
  if (joins.length + roles.length > 0) return { text: 'Needs Answer', tone: 'waiting' };
  return { text: operatorCount(onlineCount(session.roster)), tone: 'resting' };
}

/** The status-bar button that opens the Session dialog. Its label is its state. */
export function SessionTrigger() {
  const session = useSessionStore((state) => state.session);
  const { isOpen, open } = useSessionDialog();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(isOpen);
  const { text, tone } = triggerView(session);

  // A dialog opened from a toast has no opener left to return focus to.
  useEffect(() => {
    const closed = wasOpen.current && !isOpen;
    wasOpen.current = isOpen;
    if (!closed) return;
    const active = document.activeElement;
    if (!active || active === document.body) buttonRef.current?.focus();
  }, [isOpen]);

  return (
    <Button
      ref={buttonRef}
      size="md"
      label={text === 'Session' ? text : `Session, ${text}`}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      onClick={open}
      className={cn('flex-none', tone === 'waiting' && 'bg-warning-soft text-warning hover:bg-warning-soft-hover')}
    >
      {tone === 'busy' ? <Spinner size="sm" /> : <UsersThree aria-hidden="true" className="size-icon-sm" />}
      {text}
    </Button>
  );
}
