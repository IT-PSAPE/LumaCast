import { useEffect } from 'react';
import { Button, DropdownMenu, EmptyState, ScrollArea, type MenuEntry, Plus } from '@lumacast/ui';
import { getStreamService, updateStreamServiceSettings, type RecordingContainer, type StreamRuntimeStatus } from '@lumacast/stream-model';
import { useStreamStudio } from '../../application/stream-studio-context';
import { useWorkbenchContext } from '../../application/workbench-context';
import { friendlyError } from '../../shared/friendly-error';
import { CHANNEL_ICONS } from './channel-icons';
import { CHANNEL_LABELS, useChannelVisibility, type ChannelKind } from './channel-visibility';
import { CustomServerChannelCard, NdiChannelCard, RecordingChannelCard, ReplayBufferChannelCard } from './local-channel-cards';
import type { StreamSettingsPageId } from './settings-page-id';
import { useRememberedText } from './use-remembered-text';
import { YouTubeChannelCard } from './youtube-channel-card';
import { ZoomChannelCard } from './zoom-channel-card';

const STOPPED: StreamRuntimeStatus = { state: 'stopped' };
const NDI_NAME_STORAGE_KEY = 'lumastream.ndi-sender-name';

export interface ChannelListProps {
  /** Opens the app's Settings on this page. Connect buttons open `channels`. */
  onOpenSettings(page: StreamSettingsPageId): void;
  /** Bytes written to the recording so far, when the app can tell. Left out of the detail line otherwise. */
  recordingWrittenBytes?: number | null;
  /** Free space where recordings go, when the app can tell. */
  freeDiskBytes?: number | null;
  className?: string;
}

/**
 * One card per output: YouTube, Zoom, Recording, NDI, Replay buffer and a custom server. Each starts and stops on its
 * own, even while the others run. Reads the studio from the provider; which cards show is remembered per computer.
 */
export function ChannelList({ onOpenSettings, recordingWrittenBytes, freeDiskBytes, className }: ChannelListProps) {
  const { appName, registerChannelList } = useStreamStudio();
  useEffect(() => registerChannelList(), [registerChannelList]);
  const { api, working, features, runtime, actions } = useWorkbenchContext();
  const { streaming, recording, replayBuffer, ndi, workspace } = features;
  const programOutput = features.program.programProject?.output ?? runtime.project.output;
  const visibility = useChannelVisibility();
  const [ndiName, setNdiName] = useRememberedText(NDI_NAME_STORAGE_KEY, `${appName} Program`);
  const now = runtime.clockNow;
  const status = (id: string) => streaming.outputStatuses[id] ?? STOPPED;
  const remove = (kind: ChannelKind) => () => visibility.remove(kind);

  const render = (kind: ChannelKind) => {
    switch (kind) {
      case 'youtube':
        return <YouTubeChannelCard
          key={kind}
          api={api}
          settings={streaming.streamServiceSettings}
          onChange={(next) => {
            if (!streaming.isOutputActive('youtube')) streaming.setStreamServiceSettings((current) => updateStreamServiceSettings(current, { service: next.service, serverId: next.serverId, youtube: next.youtube }));
          }}
          status={status('youtube')}
          outputActive={streaming.isOutputActive('youtube')}
          startedAt={streaming.outputStartedAt.youtube ?? null}
          now={now}
          onGoLive={() => streaming.goLiveForService('youtube')}
          onStop={() => streaming.stopStreaming('youtube')}
          onOpenSettings={onOpenSettings}
          onOpenDashboard={() => {
            const dashboardUrl = getStreamService('youtube').dashboardUrl;
            if (dashboardUrl) void api.openExternal(dashboardUrl).catch((error) => actions.setActionError(`Could not open YouTube Studio: ${friendlyError(error)}`));
          }}
          onOperationStart={actions.beginProviderOperation}
          onRemove={remove(kind)}
        />;
      case 'zoom':
        return <ZoomChannelCard
          key={kind}
          api={api}
          settings={streaming.streamServiceSettings}
          onChange={(next) => {
            if (!streaming.isOutputActive('zoom')) streaming.setStreamServiceSettings((current) => ({ ...current, zoom: next.zoom }));
          }}
          status={status('zoom')}
          outputActive={streaming.isOutputActive('zoom')}
          startedAt={streaming.outputStartedAt.zoom ?? null}
          now={now}
          onGoLive={() => streaming.goLiveForService('zoom')}
          onStop={() => streaming.stopStreaming('zoom')}
          onOpenSettings={onOpenSettings}
          onOperationStart={actions.beginProviderOperation}
          onRemove={remove(kind)}
        />;
      case 'recording':
        return <RecordingChannelCard
          key={kind}
          output={programOutput}
          onContainerChange={(container: RecordingContainer) => workspace.setProjectValue((current) => ({ ...current, output: { ...current.output, recordingContainer: container } }))}
          startedAt={recording.recordingStartedAt}
          pausedAt={recording.recordingPausedAt}
          finalizing={recording.recordingFinalizing}
          duration={runtime.recordingDuration}
          writtenBytes={recordingWrittenBytes}
          freeDiskBytes={freeDiskBytes}
          working={working}
          error={recording.recordingError}
          onStart={() => void recording.startRecording()}
          onPause={recording.pauseRecording}
          onResume={recording.resumeRecording}
          onStop={recording.stopRecording}
          onShowRecordings={recording.showRecordingsFolder}
          onOpenSettings={onOpenSettings}
          onRemove={remove(kind)}
        />;
      case 'ndi':
        return <NdiChannelCard
          key={kind}
          name={ndiName}
          onNameChange={setNdiName}
          unavailable={!api.ndi}
          inUse={ndi.sendOwner !== null && !ndi.studioOwnsSender}
          sending={ndi.studioOwnsSender && ndi.sending}
          starting={ndi.studioOwnsSender && ndi.starting}
          stopping={ndi.studioOwnsSender && ndi.stopping}
          output={programOutput}
          activeFormat={ndi.studioOwnsSender ? ndi.activeFormat : null}
          error={ndi.sendError}
          onStart={(name) => void ndi.startSending(name, 1)}
          onStop={() => void ndi.stopSending()}
          onRemove={remove(kind)}
        />;
      case 'replay':
        return <ReplayBufferChannelCard
          key={kind}
          seconds={replayBuffer.replayBufferDurationSeconds}
          onSecondsChange={replayBuffer.setReplayBufferDurationSeconds}
          startedAt={replayBuffer.replayBufferStartedAt}
          error={replayBuffer.replayBufferError}
          canSave={replayBuffer.canSaveReplay}
          working={working}
          onStart={() => void replayBuffer.startReplayBuffer()}
          onStop={replayBuffer.stopReplayBuffer}
          onSave={() => void replayBuffer.saveReplay()}
          onOpenSettings={onOpenSettings}
          onRemove={remove(kind)}
        />;
      case 'custom':
        return <CustomServerChannelCard
          key={kind}
          settings={streaming.streamServiceSettings}
          status={status('custom')}
          outputActive={streaming.isOutputActive('custom')}
          startedAt={streaming.outputStartedAt.custom ?? null}
          now={now}
          onGoLive={() => streaming.goLiveForService('custom')}
          onStop={() => streaming.stopStreaming('custom')}
          onOpenSettings={onOpenSettings}
          onRemove={remove(kind)}
        />;
    }
  };

  return (
    <ScrollArea className={className ?? 'h-full'}>
      <div className="flex min-w-0 flex-col gap-2 p-2">
        {visibility.shown.length === 0
          ? <EmptyState.Root className="min-h-0 min-w-0"><EmptyState.Title>No channels</EmptyState.Title></EmptyState.Root>
          : visibility.shown.map(render)}
      </div>
    </ScrollArea>
  );
}

/** The Add channel menu: the kinds that have no card yet. Put it in a tab row or a header; it shares the list's state. */
export function ChannelAddMenu() {
  const { available, add } = useChannelVisibility();
  const entries: MenuEntry[] = available.flatMap((kind): MenuEntry[] => {
    const item: MenuEntry = { id: `channel.add.${kind}`, label: kind === 'custom' ? `${CHANNEL_LABELS[kind]}…` : CHANNEL_LABELS[kind], icon: CHANNEL_ICONS[kind], onSelect: () => add(kind) };
    return kind === 'custom' && available.length > 1 ? [{ separator: true }, item] : [item];
  });
  return (
    <DropdownMenu
      disabled={available.length === 0}
      trigger={<Button.Icon variant="ghost" size="md" label="Add channel" disabled={available.length === 0}><Plus /></Button.Icon>}
      entries={entries}
      align="end"
    />
  );
}
