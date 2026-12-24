import type { Id } from '@lumacast/kernel';
import type { SessionState } from '@lumacast/protocol';
import { Button, Spinner, useConfirm } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { startSession } from './session-account';
import { confirmJoin } from './live-output';
import { NamedLine, SessionFooter, SessionRow, SessionSection } from './session-parts';
import { operatorCount } from './session-text';
import { useSessionAction, type SessionAction } from './use-session-action';

/** Everything below the invite controls while this machine is not in a session: invites, a kept copy, sessions to join. */
export function SessionNearby({ session, action: { pending, run }, error, inviting }: {
  session: Exclude<SessionState, { phase: 'active' }>;
  action: SessionAction;
  error: string | null;
  /** People are picked, so inviting them is the next step and starting alone is not. */
  inviting: boolean;
}) {
  const confirm = useConfirm();
  const joining = session.phase === 'joining' ? session : null;
  const busy = joining !== null || pending !== null;
  const { invites, keptCopy } = session.phase === 'off' ? session : { invites: [], keptCopy: null };
  // One this operator is invited to is offered above.
  const nearby = session.listings.filter(({ id }) => !invites.some(({ listingId }) => listingId === id));

  async function join(listingId: Id, sessionName: string) {
    if (await confirmJoin(confirm, sessionName)) run(listingId, () => castApi.sessionJoin({ listingId }));
  }

  function handleDiscard(copyName: string) {
    void confirm({
      title: `Discard the copy of ${copyName}?`,
      description: 'The copy will be permanently deleted.',
      confirmLabel: 'Discard',
      tone: 'danger',
      onConfirm: () => castApi.sessionDiscardCopy(),
    });
  }

  return (
    <>
      {invites.length > 0 ? (
        <SessionSection title="Invites">
          {invites.map((invite) => (
            <SessionRow key={invite.id} name={invite.sessionName} detail={`From ${invite.hostName}`}>
              <Button size="md" disabled={busy} onClick={() => run(invite.id, () => castApi.sessionDeclineInvite({ inviteId: invite.id }))}>Decline</Button>
              <Button size="md" variant="primary" disabled={busy} onClick={() => void join(invite.listingId, invite.sessionName)}>Accept</Button>
            </SessionRow>
          ))}
        </SessionSection>
      ) : null}
      {keptCopy ? (
        <SessionSection title="Copy">
          <SessionRow name={keptCopy.name}>
            <Button size="md" disabled={busy} onClick={() => handleDiscard(keptCopy.name)}>Discard</Button>
            <Button size="md" disabled={busy} onClick={() => run('save', () => castApi.sessionSaveCopy())}>{pending === 'save' ? 'Saving…' : 'Save…'}</Button>
          </SessionRow>
        </SessionSection>
      ) : null}
      <SessionSection title="Nearby">
        {nearby.map((listing) => (
          joining?.listingId === listing.id ? <JoiningRow key={listing.id} session={joining} /> : (
            <SessionRow key={listing.id} name={listing.name} detail={listing.compatible ? operatorCount(listing.memberCount) : 'Uses a different version of LumaCast'}>
              <Button size="md" label={`Join ${listing.name}`} disabled={!listing.compatible || busy} onClick={() => void join(listing.id, listing.name)}>Join</Button>
            </SessionRow>
          )
        ))}
        {joining && !nearby.some(({ id }) => id === joining.listingId) ? <JoiningRow session={joining} /> : null}
        {nearby.length === 0 && !joining && !error ? (
          <p className="flex items-center gap-2 text-body-sm text-secondary"><Spinner size="sm" />Looking for sessions…</p>
        ) : null}
      </SessionSection>
      <SessionFooter error={error}>
        <Button size="md" variant={inviting ? 'default' : 'primary'} disabled={busy} onClick={() => run('start', startSession)}>{pending === 'start' ? 'Starting…' : 'Start Session'}</Button>
      </SessionFooter>
    </>
  );
}

function JoiningRow({ session: { sessionName, hostName, stage } }: { session: Extract<SessionState, { phase: 'joining' }> }) {
  // Its own, because the call that asked to join is still under way.
  const { pending, run } = useSessionAction();
  return (
    <SessionRow name={sessionName} detail={<span role="status">{stage === 'copying' ? 'Copying the project…' : <NamedLine name={`Waiting for ${hostName}`} />}</span>}>
      <Button size="md" disabled={pending !== null} onClick={() => run('cancel', () => castApi.sessionLeave())}>Cancel</Button>
    </SessionRow>
  );
}
