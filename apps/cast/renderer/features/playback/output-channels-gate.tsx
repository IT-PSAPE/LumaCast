import { Suspense, useEffect, useMemo, useRef } from 'react';
import { useToast } from '@lumacast/ui';
import { requestRecoveryInfo } from '../../runtime/recovery-info';
import { STREAM_DESTINATION, isStreamInput, setOutputChannelEnabled, usesNativeNdi, useOutputChannelActions, useOutputChannelsStore, useShowFeeds, type ShowPicture } from '../../contexts/output-channels';
import { castApi } from '../../runtime/cast-gateway';
import { lazyAhead } from '../../utils/lazy-ahead';

const ShowFeedOutput = lazyAhead(() => import('./show-feed').then((module) => module.ShowFeedOutput));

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
  const { toast } = useToast();
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current) return;
    let cancelled = false;
    void requestRecoveryInfo().then((info) => {
      if (cancelled) return;
      handled.current = true;
      const { channels, finishLaunch } = useOutputChannelsStore.getState();
      if (info.recovered) {
        // Main blacks out Show NDI before reloading. Stream NDI is excluded
        // from restored window channels. Neither starts again on recovery.
        const stops = channels.filter(usesNativeNdi).map((channel) => setOutputChannelEnabled(channel.id, false));
        void Promise.allSettled(stops).then((results) => {
          const failed = results.some((result) => result.status === 'rejected');
          toast({
            id: 'show-ndi-recovery', tone: 'warning', duration: null,
            title: failed ? 'Check NDI outputs' : 'NDI outputs were left off',
            description: failed
              ? 'Recovery could not confirm every output was off. Check the outputs before continuing.'
              : 'Turn on any Show or Stream NDI outputs you need after recovery.',
          });
        });
      } else if (launching) {
        for (const channel of channels) if (channel.autoStart) setEnabled(channel.id, true);
      }
      if (launching) finishLaunch();
    }).catch((error: unknown) => {
      if (cancelled) return;
      handled.current = true;
      console.error('[outputs] Recovery status could not be checked:', error);
      if (launching) {
        useOutputChannelsStore.getState().finishLaunch();
        toast({ tone: 'warning', title: 'Output auto-start skipped', description: 'Check the outputs and turn on any you need.' });
      }
    });
    return () => { cancelled = true; };
  }, [launching, setEnabled, toast]);
}

/** Draws Show for its outputs and for the Stream sources that show it. Outputs fed by Stream run inside its runtime. */
export function OutputChannelsGate() {
  const channels = useOutputChannelsStore((state) => state.channels);
  const activeIds = useOutputChannelsStore((state) => state.activeIds);
  useConnectedDisplays();
  useLaunchOutputs();
  const feeds = useShowFeeds();
  const wantedFeedIds = useOutputChannelsStore((state) => state.wantedFeedIds);
  const feedPictures = useMemo<ShowPicture[]>(() => feeds.filter(({ id }) => wantedFeedIds.includes(id))
    .map((feed) => ({ ...feed, destination: STREAM_DESTINATION })), [feeds, wantedFeedIds]);
  const outputs: ShowPicture[] = channels.filter((channel) => activeIds.has(channel.id) && !usesNativeNdi(channel) && !isStreamInput(channel.input));
  const drawn = [...outputs, ...feedPictures];
  if (drawn.length === 0) return null;
  return (
    <Suspense fallback={null}>
      {drawn.map((picture) => <ShowFeedOutput key={`${picture.destination.kind}:${picture.id}:${picture.input}`} picture={picture} />)}
    </Suspense>
  );
}
