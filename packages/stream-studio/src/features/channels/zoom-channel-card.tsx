import { Button, Select, type MenuEntry } from '@lumacast/ui';
import type { StreamAPI, StreamRuntimeStatus, StreamServiceSettings, ZoomMeeting } from '@lumacast/stream-model';
import { formatElapsed } from '../../shared/format-elapsed';
import { CreateZoomMeetingDialog } from '../../docks/zoom-dialogs';
import { ChannelCard, type ChannelState } from './channel-card';
import { CHANNEL_ICONS } from './channel-icons';
import { ChannelRunActions } from './channel-run-actions';
import { formatKbps, formatScheduleClock, formatScheduledFor, joinDetail } from './channel-format';
import { useZoomChannel, type ZoomMeetingMetadata } from './use-zoom-channel';

const NEW_MEETING = '__new-meeting__';

export interface ZoomChannelCardProps {
  api: StreamAPI;
  settings: StreamServiceSettings;
  onChange(next: StreamServiceSettings): void;
  status: StreamRuntimeStatus;
  /** This output is starting, connecting, live or cleaning up. */
  outputActive: boolean;
  startedAt: number | null;
  now: number;
  onGoLive(): void;
  onStop(): void;
  onOpenSettings(page: 'channels'): void;
  onOperationStart?: () => () => void;
  /** Without it the menu offers no Remove. */
  onRemove?: () => void;
}

function meetingLabel(meeting: ZoomMeetingMetadata): string {
  const clock = formatScheduleClock(meeting.startTime);
  return clock ? `${meeting.topic} · ${clock}` : meeting.topic;
}

/** The Zoom channel: pick a scheduled meeting, start the output into it. */
export function ZoomChannelCard({ api, settings, onChange, status, outputActive, startedAt, now, onGoLive, onStop, onOpenSettings, onOperationStart, onRemove }: ZoomChannelCardProps) {
  const channel = useZoomChannel({ api, settings, onChange, status, selectionLocked: outputActive, onOperationStart });
  const { account, meetings, accountLoading, loading, meetingChangesLocked, interactionBusy } = channel;
  const meetingId = settings.zoom.selectedMeetingId;
  const running = status.state === 'connecting' || status.state === 'live';
  const notConnected = !account && !accountLoading && !running && status.state !== 'error';

  const state: ChannelState = status.state === 'live' ? 'live'
    : status.state === 'connecting' ? 'connecting'
      : status.state === 'error' ? 'failed'
        : notConnected ? 'disconnected' : 'ready';

  const selected = channel.visibleMeeting ?? channel.selectableMeeting;
  const options: ZoomMeetingMetadata[] = selected && !meetings.some((meeting: ZoomMeeting) => meeting.id === selected.id) ? [selected, ...meetings] : meetings;

  let detail: { tone: 'default' | 'error'; text: string } | null = null;
  if (channel.unavailableReason) detail = { tone: 'default', text: channel.unavailableReason };
  else if (status.state === 'error') detail = { tone: 'error', text: channel.statusMessage };
  else if (status.state === 'connecting') detail = { tone: 'default', text: status.message ?? 'Connecting to Zoom.' };
  else if (status.state === 'live') detail = { tone: 'default', text: joinDetail([formatKbps(status.bitrateKbps)]) };
  else if (channel.accountError) detail = { tone: 'error', text: channel.accountError };
  else if (channel.meetingsError) detail = { tone: 'error', text: channel.meetingsError };
  else if (selected) detail = { tone: 'default', text: formatScheduledFor(selected.startTime, now) };

  const badge = state === 'live' && startedAt !== null ? `Live ${formatElapsed(now - startedAt, 'full')}` : undefined;
  const menu: MenuEntry[] = [
    { id: 'zoom.refresh', label: 'Refresh meetings', disabled: Boolean(channel.unavailableReason) || !account || loading || accountLoading, onSelect: () => void channel.refreshMeetings() },
    { id: 'zoom.new', label: 'New meeting…', disabled: !channel.canManageMeetings, onSelect: channel.openCreate },
    { id: 'zoom.settings', label: 'Settings', onSelect: () => onOpenSettings('channels') },
    ...(onRemove ? [{ separator: true } as const, { id: 'zoom.remove', label: 'Remove', danger: true, disabled: running || outputActive, onSelect: onRemove }] : []),
  ];

  return (
    <ChannelCard.Root state={state} aria-label="Zoom">
      <ChannelCard.Header icon={CHANNEL_ICONS.zoom} name="Zoom" status={channel.unavailableReason ? 'Unavailable' : badge} menu={menu} />
      {channel.unavailableReason ? null : state === 'disconnected'
        ? <ChannelCard.Target><Button fullWidth onClick={() => onOpenSettings('channels')}>Connect</Button></ChannelCard.Target>
        : <>
          <ChannelCard.Target>
            <Select
              aria-label="Zoom meeting"
              value={meetingId}
              placeholder={accountLoading || loading ? 'Loading meetings…' : 'Choose a meeting'}
              disabled={meetingChangesLocked || interactionBusy}
              onValueChange={(value) => {
                if (value === NEW_MEETING) { channel.openCreate(); return; }
                const next = meetings.find((meeting) => meeting.id === value);
                if (next) channel.selectMeeting(next);
              }}
            >
              {options.map((meeting) => <Select.Option key={meeting.id} value={meeting.id} textValue={meeting.topic}>{meetingLabel(meeting)}</Select.Option>)}
              {account ? <Select.Option value={NEW_MEETING}>New meeting…</Select.Option> : null}
            </Select>
          </ChannelCard.Target>
          <ChannelCard.Actions>
            <ChannelRunActions name="Zoom" state={state} canStart={Boolean(meetingId) && !meetingChangesLocked && !interactionBusy} onStart={onGoLive} onStop={onStop} cancelsConnect />
          </ChannelCard.Actions>
        </>}
      {detail && detail.text ? <ChannelCard.Detail tone={detail.tone}>{detail.text}</ChannelCard.Detail> : null}
      {status.state === 'live' && status.zoomSpotlightWarning && <ChannelCard.Detail tone="warning">{status.zoomSpotlightWarning}</ChannelCard.Detail>}
      <CreateZoomMeetingDialog open={channel.createOpen} initialDraft={settings.zoom} busy={channel.createBusy} error={channel.createError} onClose={channel.closeCreate} onSubmit={(draft) => void channel.createMeeting(draft)} />
    </ChannelCard.Root>
  );
}
