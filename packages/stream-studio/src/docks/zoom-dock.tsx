/// <reference types="vite/client" />
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { Banner, EmptyState, ListRow, Panel, Button, DropdownMenu, Label, ScrollArea, StatusDot, type MenuEntry, type StatusTone, ArrowsClockwise, DotsThree } from '@lumacast/ui';
import type { StreamAPI, StreamRuntimeStatus, StreamServiceSettings, ZoomMeeting } from '@lumacast/stream-model';
import { useZoomChannel, type ZoomMeetingMetadata } from '../features/channels';
import { formatElapsed } from '../shared/format-elapsed';
import { CreateZoomMeetingDialog, ZoomSettingsDialog } from './zoom-dialogs';
import { DOCK_BODY_VIEWPORT, dockMenuEntries } from './dock-header';
import calendarIcon from '../assets/zoom/calendar-days.svg';
import zoomWordmark from '../assets/zoom/brand-zoom.svg';

const STATUS_TONES: Record<StreamRuntimeStatus['state'], StatusTone> = { live: 'success', connecting: 'warning', error: 'error', stopped: 'neutral' };

export interface ZoomDockProps {
  api: StreamAPI;
  settings: StreamServiceSettings;
  onChange(next: StreamServiceSettings): void;
  status: StreamRuntimeStatus;
  /** Output lifecycle actions live in ControlsDock; retained as optional caller compatibility. */
  onGoLive?(): void;
  onStopStreaming?(): void;
  onOperationStart?(): () => void;
  onHide(): void;
  selectionLocked?: boolean;
  streamingStartedAt?: number | null;
  now?: number;
  style?: CSSProperties;
  /** Rule on the trailing edge between neighbouring docks. Default `end`; the last dock passes `none`. */
  divider?: 'none' | 'end';
  resizer?: ReactNode;
}

function ZoomNotice({ title, description, children, tone = 'info' }: {
  title: string;
  description?: string;
  children?: ReactNode;
  tone?: 'info' | 'warning' | 'error';
}) {
  return <EmptyState.Root className="min-h-0 min-w-0" data-tone={tone}>
    <EmptyState.Title>{title}</EmptyState.Title>
    {description && <EmptyState.Description>{description}</EmptyState.Description>}
    {children && <EmptyState.Action className="mt-0.5 flex-wrap justify-center">{children}</EmptyState.Action>}
  </EmptyState.Root>;
}

function displayMeetingTime(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return 'Time not set';
  const date = new Date(timestamp);
  const dateLabel = date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const timeLabel = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `${dateLabel} · ${timeLabel}`;
}

function ZoomBrandIcon() {
  return <span className="grid size-6 shrink-0 place-items-center overflow-hidden rounded-container bg-provider-zoom" aria-hidden="true">
    <img className="block h-auto w-3/4" src={zoomWordmark} alt="" />
  </span>;
}

function ZoomMeetingRow({ meeting, selected, disabled, rowRef, onSelect }: {
  meeting: ZoomMeeting;
  selected: boolean;
  disabled: boolean;
  rowRef?: Ref<HTMLDivElement>;
  onSelect(): void;
}) {
  return <div ref={rowRef}>
    <ListRow as="button" selected={selected} disabled={disabled} className="min-h-14" onClick={onSelect}>
      <ListRow.Leading>
        <span className="grid size-8 place-items-center rounded-control bg-tertiary" aria-hidden="true"><img className="block size-4" src={calendarIcon} alt="" width="16" height="16" /></span>
      </ListRow.Leading>
      <ListRow.Content className="py-1">
        <Label.sm tone="primary" weight={selected ? 'strong' : 'regular'}>{meeting.topic}</Label.sm>
        <Label.sm tone="muted" className="w-full">{displayMeetingTime(meeting.startTime)} · {meeting.durationMinutes} min</Label.sm>
      </ListRow.Content>
    </ListRow>
  </div>;
}

function ZoomMeetingDetails({ meeting, status, elapsed, canReturn, onReturn }: {
  meeting: ZoomMeetingMetadata;
  status: StreamRuntimeStatus;
  elapsed: string | null;
  canReturn: boolean;
  onReturn(): void;
}) {
  const statusLabel = status.state === 'live'
    ? elapsed ? `Live · ${elapsed}` : 'Live'
    : status.state === 'connecting'
      ? status.connectionPhase === 'joining' ? 'Joining meeting'
        : status.connectionPhase === 'starting-output' ? 'Starting output' : 'Connecting'
      : status.state === 'error' ? 'Error' : 'Waiting for meeting output';

  return <section className="flex min-h-full w-full min-w-0 flex-1 shrink-0 flex-col" aria-label="Selected Zoom meeting">
    <div className="flex min-w-0 flex-col gap-5 px-1 py-2">
      <div className="flex min-w-0 items-start gap-2">
        <span className="grid size-4 shrink-0 place-items-center" aria-hidden="true"><img className="block size-4" src={calendarIcon} alt="" width="16" height="16" /></span>
        <strong className="text-label-md min-w-0 truncate" title={meeting.topic}>{meeting.topic}</strong>
      </div>
      <div className="text-label-sm flex min-w-0 items-center gap-2 text-secondary" role="status" aria-live="polite" aria-atomic="true">
        <StatusDot tone={STATUS_TONES[status.state]} />
        <span className="min-w-0 truncate">{statusLabel}</span>
      </div>
      <div className="flex min-w-0 items-start gap-4 px-1 @max-[180px]/zoom:flex-col @max-[180px]/zoom:gap-2">
        <Metric label="Meeting ID" value={meeting.id} title={meeting.id} />
        <Metric label="Scheduled duration" value={`${meeting.durationMinutes} min`} />
      </div>
      <div className="text-label-sm text-secondary">{displayMeetingTime(meeting.startTime)}</div>
    </div>
    {canReturn && <div className="mt-auto flex min-w-0 px-1">
      <Button className="w-full justify-center" size="md" variant="default" onClick={onReturn}>Return</Button>
    </div>}
  </section>;
}

function Metric({ label, value, title }: { label: string; value: string; title?: string }) {
  return <div className="flex min-w-0 flex-1 flex-col gap-2">
    <Label.sm tone="muted">{label}</Label.sm>
    <Label.md tone="primary" weight="strong" className="tabular-nums" title={title}>{value}</Label.md>
  </div>;
}

export function ZoomDock({
  api,
  settings,
  onChange,
  status,
  onHide,
  onOperationStart,
  selectionLocked = false,
  streamingStartedAt = null,
  now = Date.now(),
  style,
  divider = 'end',
  resizer,
}: ZoomDockProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const channel = useZoomChannel({ api, settings, onChange, status, selectionLocked, onOperationStart });
  const {
    account, meetings, accountLoading, loading, accountBusy, createBusy, accountError, meetingsError, createError, createOpen,
    meetingChangesLocked, interactionBusy, canManageMeetings, visibleMeeting, selectedMeetingIsStale,
  } = channel;
  const firstMeetingRow = useRef<HTMLDivElement>(null);
  const returnFocusPending = useRef(false);

  useEffect(() => {
    if (!returnFocusPending.current || visibleMeeting) return;
    returnFocusPending.current = false;
    firstMeetingRow.current?.querySelector('button')?.focus();
  }, [meetings, visibleMeeting]);
  const elapsed = status.state === 'live' && streamingStartedAt !== null
    ? formatElapsed(Math.max(0, now - streamingStartedAt))
    : null;
  const safeStatusMessage = channel.statusMessage;

  function openSettings(): void {
    channel.resetAccountError();
    setSettingsOpen(true);
  }

  const menuItems: MenuEntry[] = [{ id: 'zoom.settings', label: 'Settings', onSelect: openSettings }];
  if (canManageMeetings) menuItems.push({ id: 'zoom.new-meeting', label: 'New meeting', onSelect: channel.openCreate });

  return <Panel density="compact" divider={divider} className="relative row-start-1 zoom-dock @container/zoom min-w-0 overflow-hidden" style={style}>
    <Panel.Header data-dock-handle className="cursor-grab select-none">
      <Panel.HeaderContent>
        <ZoomBrandIcon />
        <Label.md tone="primary">Zoom</Label.md>
      </Panel.HeaderContent>
      <Panel.HeaderActions>
        {account && <Button.Icon variant="ghost" size="md" label="Refresh meetings" disabled={loading || accountBusy || accountLoading} onClick={() => void channel.refreshMeetings()}><ArrowsClockwise /></Button.Icon>}
        <DropdownMenu trigger={<Button.Icon variant="ghost" size="lg" label="Zoom actions"><DotsThree /></Button.Icon>} entries={dockMenuEntries('Zoom', menuItems, onHide)} align="end" />
      </Panel.HeaderActions>
    </Panel.Header>

    <Panel.Body><ScrollArea className="h-full" viewportClassName={`${DOCK_BODY_VIEWPORT} [&>div]:max-w-full`}><div className="contents" aria-busy={accountLoading || loading}>
      {status.state === 'error' && <Banner className="shrink-0" tone="error" size="sm">{safeStatusMessage}</Banner>}
      {status.state === 'live' && status.zoomSpotlightWarning && <Banner className="shrink-0" tone="warning" size="sm">{status.zoomSpotlightWarning}</Banner>}
      {accountError && account && <Banner tone="warning" size="sm"><Banner.Icon /><Banner.Content>{accountError}</Banner.Content><Banner.Actions><Button size="sm" disabled={meetingChangesLocked || interactionBusy} onClick={() => void channel.retryAccountCheck()}>Retry</Button></Banner.Actions></Banner>}
      {meetingsError && <Banner tone="warning" size="sm"><Banner.Icon /><Banner.Content>Could not load meetings: {meetingsError}</Banner.Content><Banner.Actions><Button size="sm" disabled={loading || accountBusy || accountLoading} onClick={() => void channel.refreshMeetings()}>Retry</Button></Banner.Actions></Banner>}
      {selectedMeetingIsStale && visibleMeeting?.id === settings.zoom.selectedMeetingId && <Banner tone="warning" size="sm"><Banner.Icon /><Banner.Content>The selected meeting is unavailable. Return to choose another meeting or refresh the list.</Banner.Content><Banner.Actions><Button size="sm" disabled={loading || accountBusy} onClick={() => void channel.refreshMeetings()}>Refresh</Button></Banner.Actions></Banner>}

      {channel.unavailableReason ? <ZoomNotice title="Zoom unavailable" description={channel.unavailableReason} />
        : visibleMeeting ? <ZoomMeetingDetails
        meeting={visibleMeeting}
        status={status}
        elapsed={elapsed}
        canReturn={!meetingChangesLocked}
        onReturn={() => {
          returnFocusPending.current = true;
          channel.returnToList();
        }}
      />
        : accountLoading ? <ZoomNotice title="Loading meetings…" description="Fetching scheduled Zoom meetings." />
          : accountError && !account ? <ZoomNotice title="Could not check Zoom" description={accountError} tone="error">
            <Button size="md" onClick={() => void channel.retryAccountCheck()}>Try again</Button>
          </ZoomNotice>
            : !account ? <ZoomNotice title="Connect Zoom" description="Connect your account to choose a scheduled meeting.">
              <Button size="md" variant="default" onClick={openSettings}>Connect Zoom</Button>
            </ZoomNotice>
              : loading && meetings.length === 0 ? <ZoomNotice title="Loading meetings…" description="Fetching scheduled Zoom meetings." />
                : meetings.length === 0 && !meetingsError ? <ZoomNotice title="No scheduled meetings" description="Create a meeting to use Zoom output.">
                  <Button size="md" variant="default" disabled={!canManageMeetings} onClick={channel.openCreate}>New meeting</Button>
                </ZoomNotice>
                  : <div className="flex min-w-0 flex-col gap-1" role="list" aria-label="Scheduled Zoom meetings">
                    {meetings.map((meeting, index) => <ZoomMeetingRow
                      key={meeting.id}
                      meeting={meeting}
                      selected={settings.zoom.selectedMeetingId === meeting.id}
                      disabled={meetingChangesLocked || interactionBusy}
                      rowRef={index === 0 ? firstMeetingRow : undefined}
                      onSelect={() => channel.selectMeeting(meeting)}
                    />)}
                  </div>}
    </div></ScrollArea></Panel.Body>

    <ZoomSettingsDialog open={settingsOpen} account={account} busy={accountBusy} readOnly={meetingChangesLocked} error={accountError} onConnect={() => void channel.connectAccount()} onDisconnect={() => void channel.disconnectAccount()} onClose={() => setSettingsOpen(false)} />
    <CreateZoomMeetingDialog open={createOpen} initialDraft={settings.zoom} busy={createBusy} error={createError} onClose={channel.closeCreate} onSubmit={(draft) => void channel.createMeeting(draft)} />
    {resizer}
  </Panel>;
}
