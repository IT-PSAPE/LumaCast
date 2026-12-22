import { Lock } from '@phosphor-icons/react';
import type { SessionRole } from '@lumacast/protocol';
import { cn } from '@lumacast/ui';
import { sessionLockOwner, sessionRoleLabel, useSessionLock, useSessionStore } from '../../contexts/session/session-store';
import { NamedLine } from './session-parts';

/** Why the live controls beside it are disabled. Visible text, because a disabled button takes no pointer or focus. */
export function SessionLockLine({ controls, className }: { controls: SessionRole; className?: string }) {
  const reason = useSessionLock(controls);
  const owner = useSessionStore(({ session }) => sessionLockOwner(session, controls));
  if (!reason) return null;
  return (
    <p className={cn('flex min-w-0 items-center gap-1.5 text-body-sm text-secondary', className)}>
      <Lock aria-hidden="true" className="size-icon-sm shrink-0 text-tertiary" />
      {owner === null ? <span>{reason}</span> : <NamedLine name={owner} after={` controls ${sessionRoleLabel(controls)}`} />}
    </p>
  );
}
