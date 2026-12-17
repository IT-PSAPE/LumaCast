import { Suspense, lazy, useEffect } from 'react';
import { isStreamInput, usesNativeNdi, useOutputChannelActions, useOutputChannelsStore } from '../../contexts/output-channels';
import { castApi } from '../../runtime/cast-gateway';

const ShowFeedOutput = lazy(() => import('./show-feed').then((module) => ({ default: module.ShowFeedOutput })));

function useConnectedDisplays(): void {
  const setDisplays = useOutputChannelsStore((state) => state.setDisplays);
  useEffect(() => {
    void castApi.listOutputDisplays?.().then(setDisplays).catch((error: unknown) => {
      console.error('[outputs] displays could not be listed:', error);
    });
    return castApi.onOutputDisplaysChanged?.(setDisplays);
  }, [setDisplays]);
}

function useLaunchOutputs(): void {
  const launching = useOutputChannelsStore((state) => state.launching);
  const { setEnabled } = useOutputChannelActions();
  useEffect(() => {
    if (!launching) return;
    const { channels, finishLaunch } = useOutputChannelsStore.getState();
    for (const channel of channels) if (channel.autoStart) setEnabled(channel.id, true);
    finishLaunch();
  }, [launching, setEnabled]);
}

/** Runs the channels this window draws from Show. Those fed by Stream run inside its runtime. */
export function OutputChannelsGate() {
  const channels = useOutputChannelsStore((state) => state.channels);
  const activeIds = useOutputChannelsStore((state) => state.activeIds);
  useConnectedDisplays();
  useLaunchOutputs();
  const drawn = channels.filter((channel) => activeIds.has(channel.id) && !usesNativeNdi(channel) && !isStreamInput(channel.input));
  if (drawn.length === 0) return null;
  return (
    <Suspense fallback={null}>
      {drawn.map((channel) => <ShowFeedOutput key={`${channel.id}:${channel.input}`} channel={channel} />)}
    </Suspense>
  );
}
