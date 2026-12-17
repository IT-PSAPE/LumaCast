import { useCallback, useRef } from 'react';
import { TooltipProvider } from '@lumacast/ui';
import { CHANNEL_KINDS, StreamSettingsPage, StreamStudioProvider, useChannelVisibility, useStreamStudio, type ChannelKind, type StreamSettingsPageId } from '@lumacast/stream-studio';
import '@lumacast/stream-studio/styles.css';
import { useWorkbench } from '../../contexts/workbench-context';
import { streamSettingsTabFor } from '../../features/stream-settings';
import { StreamScreen } from '../../screens/stream/page';
import { StreamBoundary } from './stream-boundary';
import { StreamOutputs, StreamOutputsFailure, useCastFeeds } from './stream-outputs';
import { StreamPlace, type StreamPlacement } from './stream-place';
import { StreamFiguresPublisher, StreamShortcutGate, StreamSummaryPublisher } from './stream-publishers';
import { StreamStartPanel } from './stream-start-panel';
import { useStreamRuntimeStart } from './use-stream-runtime-start';

export interface StreamRuntimeProps {
  placement: StreamPlacement;
  /** The Stream settings page to show when `placement` is `settings`. */
  settingsPage: StreamSettingsPageId | null;
}

function isChannelKind(outputId: string): outputId is ChannelKind {
  return (CHANNEL_KINDS as readonly string[]).includes(outputId);
}

/**
 * The Stream host's lazy chunk: starts the stream runtime, then renders the studio provider and keeps it mounted for
 * as long as the window lives, so a stream or recording carries on while the operator works in other modes. What it
 * shows follows `placement`; with `none` it renders nothing visible.
 */
export default function StreamRuntime({ placement, settingsPage }: StreamRuntimeProps) {
  const { start, retry } = useStreamRuntimeStart();
  const { actions: { setSettingsTab, setWorkbenchMode }, overlayStack } = useWorkbench();
  const channels = useChannelVisibility();
  const castFeeds = useCastFeeds();

  const openSettings = useCallback((page: StreamSettingsPageId) => {
    setSettingsTab(streamSettingsTabFor(page));
    setWorkbenchMode('settings');
  }, [setSettingsTab, setWorkbenchMode]);

  // An output's failure is shown on its own channel card, but only while Stream is on screen and the card has one.
  // The provider applies this only while a channel list is mounted (not on the Mixer tab, in Edit or with the right
  // panel collapsed); in all other cases the global notification appears.
  const suppressRef = useRef<(outputId: string) => boolean>(() => false);
  suppressRef.current = (outputId) => placement === 'screen' && isChannelKind(outputId) && channels.shown.includes(outputId);
  const suppressOutputErrorNotification = useCallback((outputId: string) => suppressRef.current(outputId), []);

  if (start.status !== 'started') {
    const failure = start.status === 'failed' ? start.message : undefined;
    return (
      <>
        {failure !== undefined ? <StreamOutputsFailure message={failure} /> : null}
        <StreamPlace placement={placement}><StreamStartPanel failure={failure} onRetry={retry} /></StreamPlace>
      </>
    );
  }

  return (
    <TooltipProvider>
      <StreamStudioProvider
        api={window.streamApi}
        appName="LumaCast"
        onOpenSettings={() => openSettings('channels')}
        suppressOutputErrorNotification={suppressOutputErrorNotification}
        runtimeStatsPolling="on-demand"
        hostFeeds={castFeeds}
      >
        <StreamFiguresPublisher />
        <StreamSummaryPublisher />
        <StreamOutputs />
        <StreamShortcutGate active={placement === 'screen' && overlayStack.stack.length === 0} />
        <StreamPlace placement={placement}>
          <StreamBoundary fallback={(message, reset) => <StreamStartPanel failure={message} onRetry={reset} />}>
            {placement === 'screen' ? <StreamScreen onOpenSettings={openSettings} /> : settingsPage ? <SettingsSurface page={settingsPage} /> : null}
          </StreamBoundary>
        </StreamPlace>
      </StreamStudioProvider>
    </TooltipProvider>
  );
}

function SettingsSurface({ page }: { page: StreamSettingsPageId }) {
  const studio = useStreamStudio();
  if (!studio.ready) return <StreamStartPanel failure={studio.loadingError || undefined} onRetry={studio.retryLoad} />;
  return <StreamSettingsPage page={page} />;
}
