import { Suspense, useEffect, useRef } from 'react';
import { useToast } from '@lumacast/ui';
import { requestRecoveryInfo } from '../../runtime/recovery-info';
import { isStreamInput, setOutputChannelEnabled, usesNativeNdi, useOutputChannelActions, useOutputChannelsStore } from '../../contexts/output-channels';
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
