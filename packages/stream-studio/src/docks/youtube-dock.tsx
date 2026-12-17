/// <reference types="vite/client" />
import { useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowsClockwise, DotsThree } from '@phosphor-icons/react';
import { Banner, EmptyState, Panel, ScrollArea, Button, DropdownMenu, Label } from '@lumacast/ui';
import type { StreamAPI, StreamRuntimeStatus, StreamServiceSettings } from '@lumacast/stream-model';
import { getStreamService } from '@lumacast/stream-model';
import { defaultScheduledStartTime, useYouTubeChannel } from '../features/channels';
import { providerErrorMessage } from '../shared/provider-error';
import { DOCK_BODY_VIEWPORT, dockMenuEntries } from './dock-header';
import { YouTubeSettingsDialog, CreateYouTubeStreamDialog } from './youtube-dialogs';
import { YouTubeStreamDetails } from './youtube-stream-details';
import { YouTubeStreamRow } from './youtube-stream-row';
import youtubeIcon from '../assets/youtube/youtube-icon.svg';

const MANUAL_METRICS_UNAVAILABLE_MESSAGE = 'Viewer counts require a connected YouTube account and a selected stream.';

export interface YouTubeDockProps {
  api: StreamAPI;
  settings: StreamServiceSettings;
  onChange(next: StreamServiceSettings): void;
  status: StreamRuntimeStatus;
  activeOutputs: Array<{ id: string; status: StreamRuntimeStatus }>;
  streamingStartedAt: number | null;
  now: number;
  onGoLive(): void;
  onStopStreaming(outputId?: string): void;
  onOpenDashboard(): void;
  onHide(): void;
  selectionLocked?: boolean;
  onOperationStart?: () => () => void;
  style?: CSSProperties;
  /** Rule on the trailing edge between neighbouring docks. Default `end`; the last dock passes `none`. */
  divider?: 'none' | 'end';
  resizer?: ReactNode;
}

/** Problems and warnings are in-flow Banners; neutral states (loading, empty, not connected) are EmptyStates. */
function StreamNotice({
  title,
  description,
  children,
  tone = 'info',
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  tone?: 'info' | 'warning' | 'error';
}) {
  if (tone === 'info') {
    return (
      <EmptyState.Root className="min-h-0 min-w-0">
        <EmptyState.Title>{title}</EmptyState.Title>
        {description && <EmptyState.Description>{description}</EmptyState.Description>}
        {children && <EmptyState.Action className="mt-0.5 flex-wrap justify-center">{children}</EmptyState.Action>}
      </EmptyState.Root>
    );
  }
  return <Banner tone={tone} size="sm"><Banner.Icon /><Banner.Content><Banner.Title>{title}</Banner.Title>{description ? <Banner.Description>{description}</Banner.Description> : null}</Banner.Content>{children ? <Banner.Actions>{children}</Banner.Actions> : null}</Banner>;
}

export function YouTubeDock({
  api,
  settings,
  onChange,
  status,
  activeOutputs,
  onOpenDashboard,
  onHide,
  selectionLocked: selectionLockedProp,
  onOperationStart,
  style,
  divider = 'end',
  resizer,
}: YouTubeDockProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const channel = useYouTubeChannel({
    api,
    settings,
    onChange,
    status,
    outputActive: activeOutputs.some((output) => output.id === 'youtube'),
    selectionLocked: selectionLockedProp,
    onOperationStart,
  });
  const {
    account, accountLoading, accountBusy, scheduledBroadcasts, broadcastsLoading, broadcastsError, settingsError,
    createError, createBusy, createOpen, youtubeSettings, details, detailsResult, detailsLoading, detailsError,
    displayedBroadcast, hasManagedSelection, hasStaleSelection, canUseManualOutput, selectionLocked, refreshBusy,
  } = channel;

  const manualServer = getStreamService('youtube').servers.find((server) => server.id === settings.serverId);
  const manualTitle = manualServer?.url.startsWith('rtmp:') ? 'Manual RTMP' : 'Manual RTMPS';
  const hasManualOutputState = !hasManagedSelection && status.state !== 'stopped';
  const showManualDetails = canUseManualOutput || hasManualOutputState;
  const showDetails = (hasManagedSelection || showManualDetails)
    && (selectionLocked || hasManualOutputState || (!accountLoading && !broadcastsLoading));
  const selectedTitle = details?.title ?? displayedBroadcast?.title ?? (showManualDetails ? settings.youtube.title || manualTitle : 'Selected stream unavailable');

  const canReturn = hasManagedSelection && !selectionLocked && (status.state === 'stopped' || status.state === 'error');
  const openSettings = () => {
    if (selectionLocked) return;
    channel.resetSettingsError();
    setSettingsOpen(true);
  };
  const headerMenuItems = [
    { id: 'youtube.settings', label: 'YouTube settings', disabled: selectionLocked, onSelect: openSettings },
    { id: 'youtube.new-stream', label: 'New stream', disabled: !account || selectionLocked, onSelect: channel.openCreate },
    { id: 'youtube.studio', label: 'Open YouTube Studio', disabled: selectionLocked, onSelect: onOpenDashboard },
  ];

  let body: ReactNode;
  if (showDetails) {
    body = (
      <>
        {hasStaleSelection && account && !selectionLocked && <Banner tone="warning" size="sm">Selected stream is unavailable.</Banner>}
        {broadcastsError && account && <Banner tone="warning" size="sm"><Banner.Icon /><Banner.Content>Streams could not be refreshed: {broadcastsError}</Banner.Content><Banner.Actions><Button size="xs" onClick={() => void channel.refreshStreams()}>Retry</Button></Banner.Actions></Banner>}
        {detailsError && account && hasManagedSelection && (
          <Banner tone="error" size="sm"><Banner.Icon /><Banner.Content>Stream details could not be refreshed: {detailsError}</Banner.Content><Banner.Actions><Button size="xs" onClick={channel.reloadDetails}>Retry details</Button></Banner.Actions></Banner>
        )}
        <YouTubeStreamDetails
          title={selectedTitle}
          details={details}
          loading={detailsLoading}
          outputState={status.state}
          providerHealthFresh={detailsResult?.broadcastId === settings.youtube.broadcastId && detailsResult.outputState === status.state}
          metricsUnavailableMessage={showManualDetails ? MANUAL_METRICS_UNAVAILABLE_MESSAGE : undefined}
          onReturn={canReturn ? channel.clearSelection : undefined}
        />
      </>
    );
  } else if (accountLoading || broadcastsLoading) {
    body = <StreamNotice title="Loading streams…" description="Fetching upcoming streams." />;
  } else if (broadcastsError && !account) {
    body = <StreamNotice title="Could not check YouTube connection" description={broadcastsError} tone="error"><Button variant="default" onClick={() => void channel.refreshStreams()}>Try again</Button></StreamNotice>;
  } else if (!account && !canUseManualOutput) {
    body = (
      <StreamNotice title="Not connected" description="Connect YouTube in Settings to manage streams.">
        <Button variant="default" disabled={selectionLocked} onClick={openSettings}>Connect YouTube</Button>
      </StreamNotice>
    );
  } else if (broadcastsError && scheduledBroadcasts.length === 0) {
    body = <StreamNotice title="Could not load streams" description={broadcastsError} tone="error"><Button variant="default" onClick={() => void channel.refreshStreams()}>Try again</Button></StreamNotice>;
  } else if (account && scheduledBroadcasts.length === 0) {
    body = (
      <StreamNotice title="No scheduled stream" description="Create a stream to use YouTube output.">
        <Button variant="default" disabled={selectionLocked} onClick={channel.openCreate}>New stream</Button>
      </StreamNotice>
    );
  } else {
    body = (
      <>
        {broadcastsError && <Banner tone="warning" size="sm"><Banner.Icon /><Banner.Content>Streams could not be refreshed: {broadcastsError}</Banner.Content><Banner.Actions><Button size="xs" onClick={() => void channel.refreshStreams()}>Retry</Button></Banner.Actions></Banner>}
        <div className="flex min-w-0 flex-col gap-1" role="list" aria-label="Scheduled YouTube streams">
          {scheduledBroadcasts.map((broadcast) => (
            <div role="listitem" key={broadcast.id}>
              <YouTubeStreamRow stream={broadcast} disabled={selectionLocked} onSelect={channel.selectBroadcast} />
            </div>
          ))}
        </div>
      </>
    );
  }

  if (status.state === 'error' && status.message) {
    body = <><Banner tone="error" size="sm">{providerErrorMessage('YouTube', status.message, 'YouTube streaming failed.')}</Banner>{body}</>;
  }

  return (
    <Panel density="compact" divider={divider} className="relative row-start-1 youtube-dock min-w-0 overflow-hidden" style={style}>
      <Panel.Header data-dock-handle className="cursor-grab select-none">
        <Panel.HeaderContent>
          <img src={youtubeIcon} alt="" className="size-icon-lg shrink-0" draggable={false} />
          <Label.sm tone="primary">YouTube Live</Label.sm>
        </Panel.HeaderContent>
        <Panel.HeaderActions>
          {account && <Button.Icon variant="ghost" size="sm" label="Refresh streams" disabled={refreshBusy} onClick={channel.refresh}><ArrowsClockwise /></Button.Icon>}
          <DropdownMenu trigger={<Button.Icon variant="ghost" size="md" label="YouTube Live actions"><DotsThree /></Button.Icon>} entries={dockMenuEntries('YouTube Live', headerMenuItems, onHide)} align="end" />
        </Panel.HeaderActions>
      </Panel.Header>

      <Panel.Body><ScrollArea className="h-full" viewportClassName={DOCK_BODY_VIEWPORT}>{body}</ScrollArea></Panel.Body>

      <YouTubeSettingsDialog
        open={settingsOpen}
        account={account}
        busy={accountBusy || accountLoading}
        readOnly={selectionLocked}
        readClipboardText={api.readClipboardText}
        error={settingsError}
        settings={youtubeSettings}
        onChange={(nextSettings) => onChange({ ...nextSettings, service: 'youtube' })}
        onConnect={() => { void channel.connectAccount(); }}
        onDisconnect={() => { void channel.disconnectAccount(); }}
        onClose={() => setSettingsOpen(false)}
      />
      <CreateYouTubeStreamDialog
        open={createOpen}
        initialDraft={{ ...settings.youtube, broadcastId: '', scheduledStartTime: defaultScheduledStartTime(settings.youtube.scheduledStartTime) }}
        busy={createBusy}
        selectionLocked={selectionLocked}
        error={createError}
        onClose={channel.closeCreate}
        onSubmit={(draft) => { void channel.createStream(draft); }}
      />
      {resizer}
    </Panel>
  );
}
