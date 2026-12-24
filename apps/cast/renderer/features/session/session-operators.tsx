import { sessionMemberNames, SESSION_ROLES, isSessionHost, type SessionMember, type SessionRole } from '@lumacast/protocol';
import { Button, DropdownMenu, useConfirm } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { sessionRoleLabel } from '../../contexts/session/session-store';
import { SessionAccess } from './session-access';
import { hasLiveOutput } from './live-output';
import { SessionFooter, SessionRow, SessionSection } from './session-parts';
import { describeMember, joinRequestTitle, onlineCount, pendingAnswers, rolesOf, type ActiveSession } from './session-text';
import type { SessionAction } from './use-session-action';

/** Everybody in the session, on their way in or asking to be, and what each of them controls. */
export function SessionOperators({ session, action, error }: { session: ActiveSession; action: SessionAction; error: string | null }) {
  const { pending, run } = action;
  const confirm = useConfirm();
  const { roster, selfId } = session;
  const hosting = isSessionHost(session);
  const names = sessionMemberNames(roster);
  const members = [...roster.members].sort((left, right) => left.joinOrder - right.joinOrder);
  const busy = pending !== null;

  function handleLeave() {
    // Only a host that took over is past the first epoch, and ending clears the show it carried on.
    const losses = [
      ...(onlineCount(roster) > 1 ? ['Everyone else will be disconnected.'] : []),
      ...(session.epoch > 1 && hasLiveOutput() ? ['What is live on this machine will be cleared.'] : []),
    ];
    if (!hosting || losses.length === 0) { run('leave', () => castApi.sessionLeave()); return; }
    void confirm({
      title: 'End this session?',
      description: losses.join(' '),
      confirmLabel: 'End Session',
      tone: 'danger',
      onConfirm: () => castApi.sessionLeave(),
    });
  }

  return (
    <>
      <SessionSection title="Operators">
        {members.map((member) => {
          const name = names.get(member.id) ?? member.name;
          return (
            <SessionRow key={member.id} name={member.id === selfId ? `${name} (you)` : name} detail={describeMember(session, member.id)}>
              {hosting ? <HostControls session={session} member={member} name={name} action={action} />
                : member.id === selfId ? <RequestControl session={session} action={action} /> : null}
            </SessionRow>
          );
        })}
        {session.invitations.map(({ personId, name, status }) => (
          <SessionRow key={personId} name={name} detail={status === 'declined' ? 'Declined the invite' : 'Invited'}>
            <Button size="md" label={`${status === 'declined' ? 'Remove' : 'Cancel'} the invite for ${name}`} disabled={busy} onClick={() => run(personId, () => castApi.sessionCancelInvite({ personId }))}>
              {status === 'declined' ? 'Remove' : 'Cancel'}
            </Button>
          </SessionRow>
        ))}
        {session.joinRequests.map((request) => (
          <SessionRow key={request.id} name={request.name} label={joinRequestTitle(request)} detail="Wants to join">
            <Answer disabled={busy} onAnswer={(accept) => run(request.id, () => castApi.sessionAnswerJoin({ requestId: request.id, accept, roles: [] }))} />
          </SessionRow>
        ))}
      </SessionSection>
      <SessionFooter error={error}>
        <Button size="md" variant={hosting ? 'danger' : 'default'} disabled={pending === 'leave'} onClick={handleLeave}>
          {pending === 'leave' ? (hosting ? 'Ending…' : 'Leaving…') : hosting ? 'End Session' : 'Leave'}
        </Button>
      </SessionFooter>
    </>
  );
}

function Answer({ disabled, onAnswer }: { disabled: boolean; onAnswer: (accept: boolean) => void }) {
  return (
    <>
      <Button size="md" disabled={disabled} onClick={() => onAnswer(false)}>Decline</Button>
      <Button size="md" variant="primary" disabled={disabled} onClick={() => onAnswer(true)}>Accept</Button>
    </>
  );
}

/** What the host can do about one person: answer what they ask for, otherwise change what they control. */
function HostControls({ session, member, name, action: { pending, run } }: { session: ActiveSession; member: SessionMember; name: string; action: SessionAction }) {
  const { roster, selfId } = session;
  const asked = pendingAnswers(session).roles.filter((request) => request.memberId === member.id);
  if (asked.length > 0) {
    return (
      <Answer disabled={pending !== null} onAnswer={(accept) => run(member.id, async () => {
        for (const { id } of asked) await castApi.sessionAnswerRole({ requestId: id, accept });
      })} />
    );
  }
  const roles = rolesOf(roster, member.id);

  function handleChange(next: SessionRole[]) {
    const changed = SESSION_ROLES.find((role) => next.includes(role) !== roles.includes(role));
    // Somebody always has each control, so what is taken from a person comes back to the host.
    if (changed) run(member.id, () => castApi.sessionAssignRole({ role: changed, memberId: next.includes(changed) ? member.id : selfId }));
  }

  return (
    <SessionAccess
      label={`What ${name} controls`}
      value={roles}
      onChange={handleChange}
      // The host gives a control away by giving it to somebody, and nobody offline can be given one.
      isRoleDisabled={(role) => (roles.includes(role) ? member.id === selfId : !member.online)}
      className="w-48"
    />
  );
}

function RequestControl({ session, action: { pending, run } }: { session: ActiveSession; action: SessionAction }) {
  const { roster, selfId, connection, roleRequests } = session;
  if (roleRequests.length > 0) return <Button size="md" disabled>Waiting</Button>;
  const roles = SESSION_ROLES.filter((role) => roster.owners[role] !== selfId);
  return (
    <DropdownMenu
      align="end"
      disabled={connection !== 'connected' || pending !== null || roles.length === 0}
      trigger={<Button size="md">Request</Button>}
      entries={roles.map((role) => ({ id: role, label: sessionRoleLabel(role), onSelect: () => run(role, () => castApi.sessionRequestRole({ role })) }))}
    />
  );
}
