import { useCallback, useEffect, useMemo, useRef } from 'react';
import { TooltipProvider } from '@lumacast/ui';
import { CHANNEL_KINDS, StreamSettingsPage, StreamStudioProvider, StudioControl, useWorkbenchContext, useChannelVisibility, useStreamStudio, type ChannelKind, type StreamSettingsPageId, type StreamStudioProviderProps, type StudioControlProps } from '@lumacast/stream-studio';
import '@lumacast/stream-studio/styles.css';
import { useIsSessionHost, useSessionLock } from '../../contexts/session/session-store';
import { useOutputChannelsStore } from '../../contexts/output-channels';
import { useStreamControl } from '../../contexts/stream-control';
import { useWorkbench } from '../../contexts/workbench-context';
import { streamSettingsTabFor } from '../../features/stream-settings';
import { summarizeScenes, type StreamShortcutProfile } from '@lumacast/stream-model';
import { setStreamBindings, useNativeShortcuts } from '../../runtime/native-shortcuts';
import type { createStreamShortcutRelay } from './stream-shortcut-relay';
import { StreamScreen } from '../../screens/stream/page';
import { SessionStreamBridge } from './session-stream-bridge';
import { StreamBoundary } from './stream-boundary';
import { STREAM_LOCK_NOTICE } from './stream-lock-notice';
import { StreamOutputs, StreamOutputsFailure, useCastFeeds } from './stream-outputs';
import { useActiveStreamOutputs } from './stream-outputs-wanted';
import { StreamPlace, type StreamPlacement } from './stream-place';
import { StreamFiguresPublisher, StreamShortcutGate, StreamSummaryPublisher } from './stream-publishers';
import { StreamStartPanel } from './stream-start-panel';
import { useStreamRuntimeStart } from './use-stream-runtime-start';

export interface StreamRuntimeProps {
  placement: StreamPlacement;
  relay: ReturnType<typeof createStreamShortcutRelay>;
  /** The Stream settings page to show when `placement` is `settings`. */
  settingsPage: StreamSettingsPageId | null;
}

const setRunner: StudioControlProps['onRunner'] = (run) => useStreamControl.setState({ run });
const setLive: StudioControlProps['onLive'] = (live) => useStreamControl.setState({ live });

const setWantedFeeds: NonNullable<StreamStudioProviderProps['onHostFeedsWanted']> = (ids) => useOutputChannelsStore.getState().setWantedFeedIds(ids);

function isChannelKind(outputId: string): outputId is ChannelKind {
  return (CHANNEL_KINDS as readonly string[]).includes(outputId);
}

/**
 * The Stream host's lazy chunk: starts the stream runtime, then renders the studio provider and keeps it mounted for
 * as long as the window lives, so a stream or recording carries on while the operator works in other modes. What it
 * shows follows `placement`; with `none` it renders nothing visible.
 */
export default function StreamRuntime({ placement, settingsPage, relay }: StreamRuntimeProps) {
  const api = useMemo(() => ({ ...window.streamApi, onGlobalHotkey: relay.subscribe }), [relay]);
  const { start, retry } = useStreamRuntimeStart();
  const { actions: { setSettingsTab, setWorkbenchMode }, overlayStack } = useWorkbench();
  const channels = useChannelVisibility();
  const castFeeds = useCastFeeds();
  const programOnDisplay = useActiveStreamOutputs().some(({ input, destination }) => input === 'stream-program' && destination.kind === 'display');
  const hosting = useIsSessionHost();
  const lockedReason = useSessionLock('stream');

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

  useEffect(() => {
    if (start.status === 'failed') {
      relay.cancel();
      useNativeShortcuts.setState({ streamError: start.message });
    }
  }, [start, relay]);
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
        api={api}
        appName="LumaCast"
        onOpenSettings={() => openSettings('channels')}
        suppressOutputErrorNotification={suppressOutputErrorNotification}
        runtimeStatsPolling="on-demand"
        hostFeeds={castFeeds}
        onHostFeedsWanted={setWantedFeeds}
        programOnDisplay={programOnDisplay}
        lockedReason={lockedReason}
        lockNotice={STREAM_LOCK_NOTICE}
      >
        <StreamBindingPublisher relay={relay} />
        <StreamFiguresPublisher />
        <StreamSummaryPublisher />
        <StreamOutputs />
        <StudioControl onRunner={setRunner} onLive={setLive} />
        {hosting && <SessionStreamBridge />}
        <StreamShortcutGate active={placement === 'screen'} overlays={overlayStack.stack.length} />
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


// From here on the mounted studio owns edits and persistence, even off-page.
function StreamBindingPublisher({ relay }: Pick<StreamRuntimeProps, 'relay'>) {
  const { ready, loadingError, hotkeys } = useStreamStudio();
  useEffect(() => {
    if (loadingError) {
      relay.cancel();
      useNativeShortcuts.setState({ streamError: loadingError });
    }
  }, [loadingError, relay]);
  return ready && hotkeys ? <ActiveBindings relay={relay} registrationError={hotkeys.registrationError} /> : null;
}

function ActiveBindings({ registrationError, relay }: Pick<StreamRuntimeProps, 'relay'> & { registrationError: string }) {
  const { api, features: { workspace, streaming }, runtime: { project } } = useWorkbenchContext();
  const { streamServiceSettingsLoaded, retryStreamServiceSettings } = streaming;
  useEffect(() => {
    relay.setDestinationsReady(streamServiceSettingsLoaded, retryStreamServiceSettings);
    return () => relay.setDestinationsReady(false);
  }, [relay, streamServiceSettingsLoaded, retryStreamServiceSettings]);
  const { activeCollectionId, activeProfileId, setProjectValue, projectRef, isClosing } = workspace;
  const { hotkeys, sceneSwitchHotkeys, sourceVisibilityHotkeys, scenes } = project;
  useEffect(() => {
    if (!activeCollectionId || !activeProfileId) return;
    const profile = {
      activeCollectionId, activeProfileId, hotkeys, sceneSwitchHotkeys, sourceVisibilityHotkeys, registrationError,
      scenes: summarizeScenes(scenes, api.platform),
    };
    const apply = async (next: StreamShortcutProfile) => {
      if (isClosing() || next.activeCollectionId !== activeCollectionId || next.activeProfileId !== activeProfileId) {
        throw new Error('The active Stream collection or profile changed.');
      }
      const keys = { hotkeys: next.hotkeys, sceneSwitchHotkeys: next.sceneSwitchHotkeys, sourceVisibilityHotkeys: next.sourceVisibilityHotkeys };
      await api.setGlobalHotkeys(keys.hotkeys, keys.sceneSwitchHotkeys, keys.sourceVisibilityHotkeys);
      // The workspace can start switching while Electron registers the keys.
      // Its synchronous updater deliberately ignores writes during that window.
      let accepted = false;
      if (useNativeShortcuts.getState().saveProfile === apply && !isClosing()) {
        setProjectValue(current => {
          if (current !== projectRef.current) return current;
          accepted = true;
          return { ...current, ...keys };
        });
      }
      if (!accepted) {
        const current = projectRef.current;
        if (current) await api.setGlobalHotkeys(current.hotkeys, current.sceneSwitchHotkeys, current.sourceVisibilityHotkeys);
        throw new Error('Stream changed while applying shortcuts. Try again.');
      }
      return { ...next, registrationError: '' };
    };
    setStreamBindings(profile, apply);
    return () => { useNativeShortcuts.setState({ saveProfile: null }); };
  }, [activeCollectionId, activeProfileId, api, hotkeys, isClosing, projectRef, registrationError, sceneSwitchHotkeys, scenes, setProjectValue, sourceVisibilityHotkeys]);
  return null;
}
