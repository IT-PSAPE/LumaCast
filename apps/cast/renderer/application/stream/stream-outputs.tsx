import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { PreviewOutputCanvas, subscribeToCanvasFrames, useStreamStudio, useWorkbenchContext, type HostFeed } from '@lumacast/stream-studio';
import { useNdi } from '../../contexts/app-context';
import { SHOW_FEEDS, useDisplayOutput, useOutputChannelsStore, useShowFeeds, type OutputChannel } from '../../contexts/output-channels';
import { StreamOutputsFailure } from './stream-outputs-failure';
import { useActiveStreamOutputs } from './stream-outputs-wanted';

export { StreamOutputsFailure };

/** Show's pictures, as the sources Stream offers. */
export function useCastFeeds(): readonly HostFeed[] {
  const feeds = useShowFeeds();
  const streamFeeds = useOutputChannelsStore((state) => state.streamFeeds);
  return useMemo(() => feeds.map((feed) => ({
    id: feed.id, name: feed.name, stream: streamFeeds[feed.id]?.stream ?? null, warning: streamFeeds[feed.id]?.warning,
    audible: feed.input === 'show-program', offered: SHOW_FEEDS.includes(feed),
  })), [feeds, streamFeeds]);
}

/** Runs the outputs fed by Stream's Program or Preview. */
export function StreamOutputs() {
  const { ready, loadingError } = useStreamStudio();
  const channels = useActiveStreamOutputs();
  if (!ready) return loadingError ? <StreamOutputsFailure message={loadingError} /> : null;
  const preview = channels.filter((channel) => channel.input === 'stream-preview' && channel.destination.kind === 'display');
  return <>
    {channels.map((channel) => {
      if (channel.destination.kind === 'ndi') return <NdiOutput key={channel.id} channel={channel} sender={channel.destination.sender} />;
      return channel.input === 'stream-program' ? <ProgramDisplay key={channel.id} channel={channel} /> : null;
    })}
    {preview.length > 0 && <PreviewDisplays channels={preview} />}
  </>;
}

function ProgramDisplay({ channel }: { channel: OutputChannel }) {
  const { programCanvasRef } = useStreamStudio();
  useDisplayOutput(channel, programCanvasRef, subscribeToCanvasFrames);
  return null;
}

function PreviewDisplays({ channels }: { channels: OutputChannel[] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  return <>
    <PreviewOutputCanvas ref={canvasRef} />
    {channels.map((channel) => <PreviewDisplay key={channel.id} channel={channel} canvasRef={canvasRef} />)}
  </>;
}

function PreviewDisplay({ channel, canvasRef }: { channel: OutputChannel; canvasRef: RefObject<HTMLCanvasElement | null> }) {
  useDisplayOutput(channel, canvasRef, subscribeToCanvasFrames);
  return null;
}

/** Program over NDI through Stream's own sender, which carries one feed at a time. */
function NdiOutput({ channel, sender }: { channel: OutputChannel; sender: keyof ReturnType<typeof useNdi>['state']['outputConfigs'] }) {
  const { features: { ndi } } = useWorkbenchContext();
  const { state: { outputConfigs } } = useNdi();
  const { senderName } = outputConfigs[sender];
  const { id } = channel;
  const report = useOutputChannelsStore((state) => state.report);
  const owner = useRef(Symbol(`Stream NDI output ${id}`)).current;
  const attempted = useRef(false);
  const ndiRef = useRef(ndi);
  ndiRef.current = ndi;

  // Release only this route's sender, including a start that is still pending.
  useEffect(() => {
    return () => {
      attempted.current = false;
      void ndiRef.current.stopSending(owner);
      ndiRef.current.clearSendError(owner);
    };
  }, [owner, senderName]);

  useEffect(() => {
    const currentOwner = ndiRef.current.getSendOwner();
    if (currentOwner !== null && currentOwner !== owner) return;
    if (currentOwner === owner || attempted.current) return;
    attempted.current = true;
    // startSending reserves synchronously. Another route in this same effect
    // pass will see the reservation through getSendOwner().
    void ndiRef.current.startSending(senderName, 1, owner);
  }, [owner, senderName, ndi.sendOwner, ndi.sendRevision]);

  const { sending, sendOwner, sendErrors, missedFrames } = ndi;
  const blocked = sendOwner !== null && sendOwner !== owner;
  const error = sendErrors.get(owner);
  useEffect(() => {
    if (blocked) report(id, { kind: 'unavailable', message: 'Stream NDI is in use by another output. Stop it to retry.' });
    else if (error) report(id, { kind: 'unavailable', message: error });
    else if (sendOwner === owner && sending) report(id, { kind: 'live', missedFrames });
    else report(id, null);
  }, [blocked, error, id, missedFrames, owner, report, sendOwner, sending]);
  useEffect(() => () => report(id, null), [id, report]);
  return null;
}
