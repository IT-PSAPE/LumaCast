import { useState } from 'react';
import type { Id } from '@lumacast/kernel';
import { sessionMemberNames, SESSION_ROLES, isSessionHost, type SessionJoinRequest, type SessionRole } from '@lumacast/protocol';
import { Button, Checkbox, Modal, Select, Spinner, useConfirm } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { sessionRoleLabel } from '../../contexts/session/session-store';
import { hasLiveOutput } from './live-output';
import { NamedLine, SessionError, SessionRow, SessionSection } from './session-parts';
import {
  describeMember, formatSessionCode, joinRequestTitle, onlineCount, operatorCount, pendingAnswers, roleRequestTitle, type ActiveSession,
} from './session-text';
import { useSessionAction, type SessionAction } from './use-session-action';

const CONNECTION_TEXT = { reconnecting: 'Reconnecting to the host…', 'taking-over': 'Taking over from the host…' } as const;

export function SessionActiveView({ session }: { session: ActiveSession }) {
  const action = useSessionAction();
  const { pending, error, run } = action;
  const confirm = useConfirm();
  const { roster, selfId, connection, pendingMedia } = session;
  const hosting = isSessionHost(session);
  const connected = connection === 'connected';
  const names = sessionMemberNames(roster);
  const members = [...roster.members].sort((left, right) => left.joinOrder - right.joinOrder);
  const { joins, roles } = pendingAnswers(session);
  const nameFor = (memberId: Id) => {
    const name = names.get(memberId) ?? 'Someone else';
    return memberId === selfId ? `${name} (you)` : name;
  };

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
      <Modal.Body className="overflow-y-auto">
        {connection === 'connected' ? null : (
          <p role="status" className="flex items-center gap-2 px-4 pt-4 text-body-md text-warning"><Spinner size="sm" />{CONNECTION_TEXT[connection]}</p>
        )}
        {joins.length + roles.length > 0 ? (
          <SessionSection title={joins.length + roles.length === 1 ? '1 request to answer' : `${joins.length + roles.length} requests to answer`}>
            {joins.map((request) => <JoinRequestRow key={request.id} request={request} action={action} />)}
            {roles.map((request) => (
              <SessionRow
                key={request.id}
                name={names.get(request.memberId) ?? 'Someone'}
                label={roleRequestTitle(session, request)}
                detail={`Wants to control ${sessionRoleLabel(request.role)}`}
              >
                <Button size="md" disabled={pending !== null || !connected} onClick={() => run(request.id, () => castApi.sessionAnswerRole({ requestId: request.id, accept: false }))}>Decline</Button>
                <Button size="md" variant="primary" disabled={pending !== null || !connected} onClick={() => run(request.id, () => castApi.sessionAnswerRole({ requestId: request.id, accept: true }))}>Accept</Button>
              </SessionRow>
            ))}
          </SessionSection>
        ) : null}
        <SessionSection title={operatorCount(onlineCount(roster))}>
          {members.map((member) => <SessionRow key={member.id} name={nameFor(member.id)} detail={describeMember(roster, member.id)} />)}
        </SessionSection>
        <SessionSection title="Live controls">
          {SESSION_ROLES.map((role) => (
            <RoleRow
              key={role}
              role={role}
              ownerName={nameFor(roster.owners[role])}
              hosting={hosting}
              options={members.filter((member) => member.online || member.id === roster.owners[role]).map(({ id }) => ({ id, name: nameFor(id) }))}
              ownerId={roster.owners[role]}
              mine={roster.owners[role] === selfId}
              asked={session.roleRequests.some((request) => request.role === role && request.memberId === selfId)}
              disabled={!connected}
              action={action}
            />
          ))}
        </SessionSection>
        <SessionError message={error} />
      </Modal.Body>
      <Modal.Footer>
        {pendingMedia > 0 ? (
          <span className="mr-auto text-body-sm text-secondary">
            {pendingMedia === 1 ? '1 media file left to copy' : `${pendingMedia} media files left to copy`}
          </span>
        ) : null}
        <Button variant="danger" disabled={pending === 'leave'} onClick={handleLeave}>
          {pending === 'leave' ? (hosting ? 'Ending…' : 'Leaving…') : hosting ? 'End Session' : 'Leave'}
        </Button>
      </Modal.Footer>
    </>
  );
}

function JoinRequestRow({ request, action: { pending, run } }: { request: SessionJoinRequest; action: SessionAction }) {
  const [roles, setRoles] = useState<readonly SessionRole[]>([]);

  function answer(accept: boolean) {
    run(request.id, () => castApi.sessionAnswerJoin({ requestId: request.id, accept, roles: accept ? [...roles] : [] }));
  }

  return (
    <div className="flex flex-col gap-2">
      <SessionRow name={request.name} label={joinRequestTitle(request)} detail="Wants to join">
        <output aria-label={`Code for ${request.name}`} className="text-label-md tabular-nums text-primary">{formatSessionCode(request.code)}</output>
        <Button size="md" disabled={pending !== null} onClick={() => answer(false)}>Decline</Button>
        <Button size="md" variant="primary" disabled={pending !== null} onClick={() => answer(true)}>Allow</Button>
      </SessionRow>
      <fieldset className="flex flex-wrap items-center gap-4">
        <legend className="sr-only">{`What ${request.name} controls`}</legend>
        {SESSION_ROLES.map((role) => (
          <Checkbox
            key={role}
            label={sessionRoleLabel(role)}
            checked={roles.includes(role)}
            onCheckedChange={(checked) => setRoles((current) => SESSION_ROLES.filter((entry) => (entry === role ? checked : current.includes(entry))))}
          />
        ))}
        {roles.length === 0 ? <span className="text-body-sm text-tertiary">View only</span> : null}
      </fieldset>
    </div>
  );
}

function RoleRow({ role, ownerId, ownerName, options, hosting, mine, asked, disabled, action: { pending, run } }: {
  role: SessionRole;
  ownerId: Id;
  ownerName: string;
  options: Array<{ id: Id; name: string }>;
  hosting: boolean;
  mine: boolean;
  asked: boolean;
  disabled: boolean;
  action: SessionAction;
}) {
  const label = sessionRoleLabel(role);
  if (hosting) {
    return (
      <SessionRow name={label}>
        <Select<Id>
          aria-label={label}
          value={ownerId}
          disabled={disabled}
          className="w-48"
          onValueChange={(memberId) => { if (memberId !== ownerId) run(role, () => castApi.sessionAssignRole({ role, memberId })); }}
        >
          {options.map((option) => <Select.Option key={option.id} value={option.id} textValue={option.name}><NamedLine name={option.name} /></Select.Option>)}
        </Select>
      </SessionRow>
    );
  }
  return (
    <SessionRow name={label} detail={<NamedLine name={ownerName} />}>
      {mine ? null : (
        <Button size="md" label={asked ? `Waiting for ${label}` : `Request ${label}`} disabled={disabled || asked || pending !== null}
          onClick={() => run(role, () => castApi.sessionRequestRole({ role }))}>
          {asked ? 'Waiting' : 'Request'}
        </Button>
      )}
    </SessionRow>
  );
}
