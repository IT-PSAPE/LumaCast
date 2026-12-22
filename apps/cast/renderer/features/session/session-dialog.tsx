import { useLayoutEffect, useRef } from 'react';
import type { SessionState } from '@lumacast/protocol';
import { Modal } from '@lumacast/ui';
import { useSessionStore } from '../../contexts/session/session-store';
import { useSessionDialog } from '../../contexts/session-dialog-context';
import { SessionActiveView } from './session-active-view';
import { SessionJoiningView } from './session-joining-view';
import { SessionOffView } from './session-off-view';

function dialogTitle(session: SessionState): string {
  if (session.phase === 'off') return 'Session';
  return session.phase === 'joining' ? `Join ${session.sessionName}` : session.sessionName;
}

export function SessionDialog() {
  const session = useSessionStore((state) => state.session);
  const { close } = useSessionDialog();
  const contentRef = useRef<HTMLDivElement>(null);
  const shown = useRef(false);

  // The host can replace or disable the focused control at any moment. Keep the keyboard inside the dialog.
  useLayoutEffect(() => {
    if (!shown.current) { shown.current = true; return; }
    const active = document.activeElement;
    if (!active || active === document.body || active.matches(':disabled')) contentRef.current?.focus();
  }, [session]);

  return (
    <Modal open onClose={close} size="sm">
      <Modal.Header><Modal.Title className="truncate"><span title={dialogTitle(session)}>{dialogTitle(session)}</span></Modal.Title></Modal.Header>
      <div ref={contentRef} tabIndex={-1} data-ui-region="session-dialog" className="flex min-h-0 flex-1 flex-col outline-none">
        {session.phase === 'off' ? <SessionOffView session={session} />
          : session.phase === 'joining' ? <SessionJoiningView session={session} />
          : <SessionActiveView session={session} />}
      </div>
    </Modal>
  );
}
