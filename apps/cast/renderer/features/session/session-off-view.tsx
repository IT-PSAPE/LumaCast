import { useEffect, useRef, useState } from 'react';
import type { SessionListing, SessionState } from '@lumacast/protocol';
import { Banner, Button, Field, Modal, Spinner, TextField, useConfirm } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { useLocalStorage } from '@renderer/hooks/use-local-storage';
import { hasLiveOutput } from './live-output';
import { SessionError, SessionRow, SessionSection } from './session-parts';
import { END_TITLES, operatorCount } from './session-text';
import { useSessionAction } from './use-session-action';

const OPERATOR_NAME_KEY = 'lumacast.session.operator-name';
// Leaves room for "’s Session" within the protocol's 80 characters.
const MAX_OPERATOR_NAME = 60;
const readName = (raw: string) => raw || null;

export function SessionOffView({ session }: { session: Extract<SessionState, { phase: 'off' }> }) {
  const [storedName, setName] = useLocalStorage<string | null>(OPERATOR_NAME_KEY, null, readName);
  const [suggestedName, setSuggestedName] = useState('');
  const name = storedName ?? suggestedName;
  const [nameMissing, setNameMissing] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const { pending, error, run } = useSessionAction();
  const { pending: searching, error: searchError, run: runSearch } = useSessionAction();
  const confirm = useConfirm();
  const { lastEnd, keptCopy, listings } = session;

  useEffect(() => {
    runSearch('discover', async () => {
      const { suggestedName: suggestion } = await castApi.sessionDiscover();
      setSuggestedName(suggestion?.slice(0, MAX_OPERATOR_NAME) ?? '');
    });
  }, [runSearch]);

  function withName(action: (operatorName: string) => void) {
    const operatorName = name.trim();
    if (operatorName) { action(operatorName); return; }
    setNameMissing(true);
    nameRef.current?.focus();
  }

  function handleStart() {
    withName((operatorName) => run('start', () => castApi.sessionStart({ name: `${operatorName}’s Session`, operatorName })));
  }

  function handleJoin(listing: SessionListing) {
    withName((operatorName) => { void join(listing, operatorName); });
  }

  async function join(listing: SessionListing, operatorName: string) {
    const agreed = !hasLiveOutput() || await confirm({
      title: `Join ${listing.name}?`,
      description: 'Joining replaces what is live on this machine.',
      confirmLabel: 'Join',
    });
    if (agreed) run(listing.id, () => castApi.sessionJoin({ listingId: listing.id, operatorName }));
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
      <Modal.Body className="overflow-y-auto">
        {lastEnd && lastEnd.reason !== 'left' ? (
          <div className="px-4 pt-4">
            <Banner tone="warning">
              <Banner.Icon />
              <Banner.Content>
                <Banner.Title>{END_TITLES[lastEnd.reason]}</Banner.Title>
                {lastEnd.message ? <Banner.Description>{lastEnd.message}</Banner.Description> : null}
              </Banner.Content>
            </Banner>
          </div>
        ) : null}
        {keptCopy ? (
          <SessionSection title="A copy was kept">
            <SessionRow name={keptCopy.name}>
              <Button size="md" disabled={pending !== null} onClick={() => handleDiscard(keptCopy.name)}>Discard</Button>
              <Button size="md" disabled={pending !== null} onClick={() => run('save', () => castApi.sessionSaveCopy())}>
                {pending === 'save' ? 'Saving…' : 'Save…'}
              </Button>
            </SessionRow>
          </SessionSection>
        ) : null}
        <Field className="px-4 py-4" invalid={nameMissing}>
          <Field.Label>Your name</Field.Label>
          <TextField
            ref={nameRef}
            value={name}
            maxLength={MAX_OPERATOR_NAME}
            autoComplete="off"
            spellCheck={false}
            onValueChange={(next) => { setName(next); setNameMissing(false); }}
          />
          {nameMissing ? <Field.Error>Enter your name.</Field.Error> : null}
        </Field>
        <SessionSection title="Nearby sessions">
          {listings.map((listing) => (
            <SessionRow
              key={listing.id}
              name={listing.name}
              detail={listing.compatible ? operatorCount(listing.memberCount) : 'Uses a different version of LumaCast'}
            >
              <Button size="md" label={`Join ${listing.name}`} disabled={!listing.compatible || pending !== null} onClick={() => handleJoin(listing)}>
                {pending === listing.id ? 'Joining…' : 'Join'}
              </Button>
            </SessionRow>
          ))}
          {listings.length === 0 && (searching !== null || !searchError) ? (
            <p className="flex items-center gap-2 text-body-sm text-secondary"><Spinner size="sm" />Looking for sessions…</p>
          ) : null}
        </SessionSection>
        {/* A failed join is already explained at the top. */}
        <SessionError message={(error === lastEnd?.message ? null : error) ?? searchError} />
      </Modal.Body>
      <Modal.Footer>
        <Button variant="primary" disabled={pending !== null} onClick={handleStart}>
          {pending === 'start' ? 'Starting…' : 'Start Session'}
        </Button>
      </Modal.Footer>
    </>
  );
}
