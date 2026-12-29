import { Gear, UsersThree } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isSessionHost, type SessionPerson, type SessionState } from '@lumacast/protocol';
import { Banner, Button, Label, Popover, Spinner, StatusDot, useConfirm } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { useSessionPopover } from '../../contexts/session-popover-context';
import { useSessionStore } from '../../contexts/session/session-store';
import { useWorkbench } from '../../contexts/workbench-context';
import { keepActivationKeys } from '../../utils/keep-activation-keys';
import { SessionInviteForm } from './session-invite-form';
import { SessionNearby } from './session-nearby';
import { SessionOperators } from './session-operators';
import { loadSessionAccount } from './session-account';
import { END_TITLES, describeKeptOut, needsAnswer, onlineCount, operatorCount } from './session-text';
import { useSessionAction, type SessionAction } from './use-session-action';

interface TriggerView {
  state: string | null;
  dot: 'success' | 'warning' | null;
}

function triggerView(session: SessionState): TriggerView {
  if (needsAnswer(session)) return { state: 'Needs Answer', dot: 'warning' };
  if (session.phase === 'off') return { state: null, dot: null };
  if (session.phase === 'joining') return { state: 'Joining…', dot: null };
  if (session.connection === 'reconnecting') return { state: 'Reconnecting…', dot: 'warning' };
  if (session.connection === 'taking-over') return { state: 'Taking Over…', dot: 'warning' };
  return { state: operatorCount(onlineCount(session.roster)), dot: 'success' };
}

/** The title-bar button for working together, and everything about it in the pop-over it opens. */
export function SessionPopover() {
  const session = useSessionStore((state) => state.session);
  const { isOpen, open, close } = useSessionPopover();
  const { state, dot } = triggerView(session);
  return (
    <Popover.Root open={isOpen} onOpenChange={(next) => (next ? open() : close())}>
      <span className="relative inline-flex">
        <Popover.Trigger
          render={(
            <Button.Icon size="md" label={state ? `Session, ${state}` : 'Session'} title={state ? `Session · ${state}` : 'Session'} onKeyDown={keepActivationKeys}>
              <UsersThree />
            </Button.Icon>
          )}
        />
        {dot ? <StatusDot tone={dot} className="pointer-events-none absolute -top-px -right-px" /> : null}
      </span>
      <Popover.Content placement="bottom-end" className="max-h-(--available-height) w-100 max-w-(--available-width) p-0">
        <SessionPanel onClose={close} />
      </Popover.Content>
    </Popover.Root>
  );
}

function SessionPanel({ onClose }: { onClose: () => void }) {
  const session = useSessionStore((state) => state.session);
  const { actions: { setSettingsTab, setWorkbenchMode } } = useWorkbench();
  const action = useSessionAction();
  const [invited, setInvited] = useState<readonly SessionPerson[]>([]);
  const { error: searchError, run: runSearch } = useSessionAction();
  const panelRef = useRef<HTMLElement>(null);
  const shown = useRef(false);
  const off = session.phase === 'off';
  const title = session.phase === 'active' ? session.sessionName : 'Session';
  // A failed join is already explained at the top.
  const error = off && action.error === session.lastEnd?.message ? null : action.error;

  useEffect(() => { if (off) runSearch('discover', loadSessionAccount); }, [off, runSearch]);

  // The host can replace or disable the focused control at any moment. Keep the keyboard inside the pop-over.
  useLayoutEffect(() => {
    if (!shown.current) { shown.current = true; return; }
    const active = document.activeElement;
    if (active?.matches(':disabled') && panelRef.current?.contains(active)) panelRef.current.focus();
  }, [session]);

  function handleOpenSettings() {
    setSettingsTab('account');
    setWorkbenchMode('settings');
    onClose();
  }

  return (
    <section ref={panelRef} tabIndex={-1} aria-labelledby="session-popover-title" data-ui-region="session-popover" className="outline-none">
      <header className="flex items-center gap-1 py-2 pr-2 pl-3">
        <h2 id="session-popover-title" className="flex min-w-0 flex-1" title={title}>
          <Label.md tone="primary" weight="strong" className="truncate">{title}</Label.md>
        </h2>
        <Button.Icon variant="ghost" size="md" label="Open Account settings" onClick={handleOpenSettings}><Gear /></Button.Icon>
      </header>
      <div className="divide-y divide-secondary border-t border-secondary">
        <div>
          <SessionStatus session={session} action={action} />
          {session.phase !== 'active' || isSessionHost(session) ? <SessionInviteForm session={session} invited={invited} onInvitedChange={setInvited} action={action} /> : null}
        </div>
        {session.phase === 'active'
          ? <SessionOperators session={session} action={action} error={error} />
          : <SessionNearby session={session} action={action} error={error ?? searchError} inviting={invited.length > 0} />}
      </div>
    </section>
  );
}

const CONNECTION_TEXT = { reconnecting: 'Reconnecting to the host…', 'taking-over': 'Taking over from the host…' } as const;

/** What has to be known before anything else: why the last session ended, or that this one is not settled yet. */
function SessionStatus({ session, action }: { session: SessionState; action: SessionAction }) {
  if (session.phase === 'off' && session.lastEnd && session.lastEnd.reason !== 'left') {
    const { reason, message } = session.lastEnd;
    return (
      <div className="px-3 pt-3">
        <Banner tone="warning">
          <Banner.Icon />
          <Banner.Content>
            <Banner.Title>{END_TITLES[reason]}</Banner.Title>
            {message ? <Banner.Description>{message}</Banner.Description> : null}
          </Banner.Content>
        </Banner>
      </div>
    );
  }
  if (session.phase !== 'active') return null;
  const { connection, pendingMedia } = session;
  if (connection !== 'connected') {
    return (
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 p-3">
        <p role="status" className="flex items-center gap-2 text-body-md text-warning"><Spinner size="sm" />{CONNECTION_TEXT[connection]}</p>
        <ContinueWithout session={session} action={action} />
      </div>
    );
  }
  if (pendingMedia === 0) return null;
  return (
    <p role="status" className="flex items-center gap-2 p-3 text-body-md text-secondary">
      <Spinner size="sm" />{pendingMedia === 1 ? '1 media file left to copy' : `${pendingMedia} media files left to copy`}
    </p>
  );
}

/** Only a person can tell a host that is slow from a machine that is no host at all. */
function ContinueWithout({ session, action: { pending } }: { session: SessionState; action: SessionAction }) {
  const confirm = useConfirm();
  const keptOut = describeKeptOut(session);
  if (!keptOut) return null;
  const { memberId, name, missing } = keptOut;

  function handleContinue() {
    void confirm({
      title: `Continue without ${name}?`,
      description: `${name} has not let this computer back in. Changes that only ${missing} made will not be in the session.`,
      confirmLabel: 'Continue',
      tone: 'danger',
      onConfirm: () => castApi.sessionContinueWithout({ memberId }),
    });
  }

  return <Button size="md" disabled={pending !== null} onClick={handleContinue}>{`Continue Without ${name}`}</Button>;
}
