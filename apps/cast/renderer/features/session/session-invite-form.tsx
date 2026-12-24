import { useState } from 'react';
import type { SessionPerson, SessionRole, SessionState } from '@lumacast/protocol';
import { Button, TagPicker } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { SessionAccess } from './session-access';
import { startSession } from './session-account';
import { SessionRowText } from './session-parts';
import type { SessionAction } from './use-session-action';

const PERSON_STATUS: Record<SessionPerson['status'], string> = {
  available: 'On this network',
  'in-session': 'In another session',
  incompatible: 'Uses a different version of LumaCast',
};
const NOBODY: SessionPerson[] = [];
const plainId = (text: string) => text.replace(/[\s-]/g, '').toUpperCase();

function matchesPerson(person: SessionPerson, query: string): boolean {
  return person.name.toLowerCase().includes(query.toLowerCase()) || plainId(person.accountId).startsWith(plainId(query));
}

/** People to bring in, all with the same access. Each can be given more or less once they are in. */
export function SessionInviteForm({ session, invited, onInvitedChange, action: { pending, run } }: {
  session: SessionState;
  invited: readonly SessionPerson[];
  onInvitedChange: (invited: readonly SessionPerson[]) => void;
  action: SessionAction;
}) {
  const [roles, setRoles] = useState<SessionRole[]>([]);
  const joining = session.phase === 'joining';
  const people = joining ? NOBODY : session.people;
  const waiting = session.phase === 'active' ? session.invitations.filter(({ status }) => status === 'waiting').map(({ personId }) => personId) : [];
  const suggested = people
    .filter((person) => !waiting.includes(person.id))
    .sort((left, right) => Number(left.status !== 'available') - Number(right.status !== 'available') || left.name.localeCompare(right.name));
  const disabled = joining || pending !== null;

  function handleInvite() {
    run('invite', async () => {
      if (session.phase === 'off') await startSession();
      await castApi.sessionInvite({ personIds: invited.map(({ id }) => id), roles });
      onInvitedChange(NOBODY);
      setRoles([]);
    });
  }

  return (
    <div role="group" aria-label="Invite" className="flex flex-col gap-3 p-3">
      <TagPicker<SessionPerson>
        aria-label="Invite by name or ID"
        placeholder="Invite by name or ID"
        value={invited}
        onValueChange={onInvitedChange}
        items={suggested}
        itemKey={(person) => person.id}
        itemLabel={(person) => person.name}
        matches={matchesPerson}
        isItemDisabled={(person) => person.status !== 'available'}
        renderItem={(person) => {
          const namesake = people.some((other) => other.id !== person.id && other.name === person.name);
          return <SessionRowText name={person.name} detail={namesake && person.status === 'available' ? person.accountId : PERSON_STATUS[person.status]} />;
        }}
        emptyText="Nobody on this network by that name or ID"
        disabled={disabled}
      />
      <div className="flex items-center gap-2">
        <SessionAccess label="Access for everyone invited" value={roles} onChange={setRoles} disabled={disabled} className="flex-1" />
        <Button size="md" variant={invited.length > 0 ? 'primary' : 'default'} disabled={disabled || invited.length === 0} onClick={handleInvite}>
          {pending === 'invite' ? 'Inviting…' : 'Invite'}
        </Button>
      </div>
    </div>
  );
}
