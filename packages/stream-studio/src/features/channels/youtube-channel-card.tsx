import { useState } from 'react';
import { Button, Modal, Select, useConfirm, type MenuEntry } from '@lumacast/ui';
import type { StreamAPI, StreamRuntimeStatus, StreamServiceSettings } from '@lumacast/stream-model';
import { getStreamService } from '@lumacast/stream-model';
import { formatElapsed } from '../../shared/format-elapsed';
import { providerErrorMessage } from '../../shared/provider-error';
import { YouTubeStreamDetails } from '../../docks/youtube-stream-details';
import { ChannelCard, type ChannelState } from './channel-card';
import { CHANNEL_ICONS } from './channel-icons';
import { ChannelRunActions } from './channel-run-actions';
import { formatScheduleShort } from '../../shared/format-schedule';
import { formatKbps, formatScheduledFor, joinDetail } from './channel-format';
import { useYouTubeChannel } from './use-youtube-channel';
import { YouTubeStreamDialog } from './youtube-stream-dialog';

const NEW_STREAM = '__new-stream__';
const HEALTH_LABELS = { excellent: 'Excellent', warning: 'Warning', error: 'Error' } as const;

export interface YouTubeChannelCardProps {
  api: StreamAPI;
  settings: StreamServiceSettings;
  onChange(next: StreamServiceSettings): void;
  status: StreamRuntimeStatus;
  /** This output is starting, connecting, live or cleaning up. */
  outputActive: boolean;
  startedAt: number | null;
  now: number;
  onGoLive(): void;
  /** Skips the wait for the start time. */
  onGoLiveNow(): void;
  onStop(): void;
  onOpenSettings(page: 'channels'): void;
  onOpenDashboard(): void;
  onOperationStart?: () => () => void;
  /** Without it the menu offers no Remove. */
  onRemove?: () => void;
}

/** The YouTube channel: pick a scheduled stream, start it, watch it. */
export function YouTubeChannelCard({ api, settings, onChange, status, outputActive, startedAt, now, onGoLive, onGoLiveNow, onStop, onOpenSettings, onOpenDashboard, onOperationStart, onRemove }: YouTubeChannelCardProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const running = status.state === 'connecting' || status.state === 'live';
  const channel = useYouTubeChannel({ api, settings, onChange, status, outputActive, onOperationStart, detailsShown: running || detailsOpen });
  const { account, accountLoading, scheduledBroadcasts, displayedBroadcast, details, selectionLocked, canUseManualOutput } = channel;
  const broadcastId = settings.youtube.broadcastId;
  const confirm = useConfirm();
  const reconnecting = status.state === 'connecting' && status.reconnectAttempt !== undefined;
  const loading = accountLoading || channel.broadcastsLoading;
  const manual = !account && canUseManualOutput;
  const notConnected = !account && !canUseManualOutput && !loading && !running && status.state !== 'error';

  const state: ChannelState = status.state === 'live' ? 'live'
    : status.state === 'connecting' ? 'connecting'
      : status.state === 'error' ? 'failed'
        : notConnected ? 'disconnected' : 'ready';

  const options = displayedBroadcast && !scheduledBroadcasts.some((broadcast) => broadcast.id === displayedBroadcast.id)
    ? [displayedBroadcast, ...scheduledBroadcasts]
    : scheduledBroadcasts;
  const manualServer = getStreamService('youtube').servers.find((server) => server.id === channel.youtubeSettings.serverId);
  const manualTitle = manualServer?.url.startsWith('rtmp:') ? 'Manual RTMP' : 'Manual RTMPS';
  const canStart = !selectionLocked && !loading && (displayedBroadcast !== null || (Boolean(broadcastId) && channel.error !== '') || manual);

  let detail: { tone: 'default' | 'error'; text: string } | null = null;
  if (status.state === 'error') {
    detail = { tone: 'error', text: providerErrorMessage('YouTube', status.message, 'YouTube streaming failed.') };
  } else if (status.state === 'connecting') {
    detail = { tone: 'default', text: reconnecting ? `Attempt ${status.reconnectAttempt}` : status.message ?? 'Connecting to YouTube' };
  } else if (status.state === 'live' && status.notSending) {
    detail = { tone: 'default', text: 'Nothing is reaching YouTube' };
  } else if (status.state === 'live') {
    const health = details && details.health !== 'waiting' ? HEALTH_LABELS[details.health] : null;
    const viewers = details?.currentViewers;
    detail = { tone: 'default', text: joinDetail([typeof viewers === 'number' ? `${viewers} watching` : null, health, status.reducedBitrateKbps !== undefined ? 'Reduced quality' : null, formatKbps(status.bitrateKbps)]) };
  } else if (outputActive) {
    detail = { tone: 'default', text: 'Ending the stream…' };
  } else if (channel.error) {
    detail = { tone: 'error', text: channel.error };
  } else if (displayedBroadcast) {
    detail = { tone: 'default', text: displayedBroadcast.status === 'live' ? 'Live on YouTube' : formatScheduledFor(displayedBroadcast.scheduledStartTime, now) };
  }

  const waiting = status.state === 'connecting' && status.startsAt !== undefined;
  const badge = waiting ? 'Not live yet' : state === 'live' && status.notSending ? 'Not sending' : state === 'live' && startedAt !== null ? `${status.unconfirmed ? 'Sending' : 'Live'} ${formatElapsed(now - startedAt, 'full')}` : reconnecting ? 'Reconnecting' : undefined;
  const endStream = async () => {
    const ok = await confirm({
      title: 'End this YouTube stream?',
      description: 'It stops for everyone watching and cannot be started again.',
      confirmLabel: 'End Stream',
      tone: 'danger',
    });
    if (ok) onStop();
  };
  const menu: MenuEntry[] = [
    { id: 'youtube.edit', label: 'Edit stream…', disabled: !account || !broadcastId || channel.hasStaleSelection, onSelect: channel.openEdit },
    { id: 'youtube.copy', label: 'Copy link', disabled: !broadcastId, onSelect: () => void channel.copyLink() },
    { id: 'youtube.new', label: 'New stream…', disabled: !account || selectionLocked, onSelect: channel.openCreate },
    { separator: true },
    { id: 'youtube.refresh', label: 'Refresh streams', disabled: !account || channel.refreshBusy, onSelect: channel.refresh },
    { id: 'youtube.details', label: 'Stream details', disabled: !broadcastId && !manual, onSelect: () => setDetailsOpen(true) },
    { id: 'youtube.studio', label: 'Open YouTube Studio', onSelect: onOpenDashboard },
    { id: 'youtube.settings', label: 'Settings', onSelect: () => onOpenSettings('channels') },
    ...(onRemove ? [{ separator: true } as const, { id: 'youtube.remove', label: 'Remove', danger: true, disabled: running || outputActive, onSelect: onRemove }] : []),
  ];

  const signIn = (state === 'disconnected' || channel.needsReconnect) && !running && !manual;
  const nothingScheduled = Boolean(account) && !loading && !running && !broadcastId && options.length === 0 && !channel.error;

  return (
    <ChannelCard.Root state={state} aria-label="YouTube">
      <ChannelCard.Header icon={CHANNEL_ICONS.youtube} name="YouTube" status={badge} menu={menu} />
      {signIn || nothingScheduled
        ? <div className="col-span-2">
          {signIn
            ? <Button fullWidth disabled={channel.accountBusy || selectionLocked} onClick={() => void channel.connectAccount()}>{channel.accountBusy ? 'Connecting…' : channel.needsReconnect ? 'Reconnect' : 'Connect'}</Button>
            : <Button fullWidth disabled={selectionLocked} onClick={channel.openCreate}>New Stream…</Button>}
        </div>
        : <>
          <ChannelCard.Target>
            <Select
              aria-label="YouTube stream"
              value={manual ? 'manual' : options.some((broadcast) => broadcast.id === broadcastId) ? broadcastId : ''}
              placeholder={loading ? 'Loading streams…' : 'Choose a stream'}
              disabled={selectionLocked || loading}
              onValueChange={(value) => {
                if (value === NEW_STREAM) { channel.openCreate(); return; }
                const next = options.find((broadcast) => broadcast.id === value);
                if (next) channel.selectBroadcast(next);
              }}
            >
              {manual ? <Select.Option value="manual">{settings.youtube.title || manualTitle}</Select.Option> : null}
              {options.map((broadcast) => <Select.Option key={broadcast.id} value={broadcast.id} textValue={broadcast.title}>{joinDetail([broadcast.title, broadcast.status === 'live' && !running ? 'Live now' : formatScheduleShort(broadcast.scheduledStartTime, now)])}</Select.Option>)}
              {account && options.length > 0 ? <Select.Separator /> : null}
              {account ? <Select.Option value={NEW_STREAM}>New stream…</Select.Option> : null}
            </Select>
          </ChannelCard.Target>
          <ChannelCard.Actions>
            {(state === 'live' || reconnecting) && !manual
              ? <Button variant="danger" aria-label="End YouTube stream" onClick={() => void endStream()}>End</Button>
              : <ChannelRunActions name="YouTube" state={state} canStart={canStart} onStart={onGoLive} onStop={onStop} cancelsConnect={!reconnecting} />}
          </ChannelCard.Actions>
        </>}
      {detail?.text ? detail.tone === 'error' ? <ChannelCard.Problem message={detail.text} /> : <ChannelCard.Detail>{detail.text}</ChannelCard.Detail> : null}
      {waiting ? <div className="col-span-2"><Button fullWidth onClick={onGoLiveNow}>Go Live Now</Button></div> : null}

      <YouTubeStreamDialog api={api} channel={channel} settings={settings} />
      {detailsOpen ? (
        <Modal open onClose={() => setDetailsOpen(false)} size="sm">
          <Modal.Header><Modal.Title>Stream details</Modal.Title></Modal.Header>
          <div className="flex min-w-0 flex-col gap-3 p-3">
            <YouTubeStreamDetails
              title={details?.title ?? displayedBroadcast?.title ?? settings.youtube.title ?? manualTitle}
              details={details}
              loading={channel.detailsLoading}
              outputState={status.state}
              providerHealthFresh={channel.detailsResult?.broadcastId === broadcastId && channel.detailsResult.outputState === status.state}
            />
            {channel.detailsError ? <p role="alert" className="text-label-sm text-error">{channel.detailsError}</p> : null}
            <div className="flex justify-end"><Button onClick={() => setDetailsOpen(false)}>Done</Button></div>
          </div>
        </Modal>
      ) : null}
    </ChannelCard.Root>
  );
}
