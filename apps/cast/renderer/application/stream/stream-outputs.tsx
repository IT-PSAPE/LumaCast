import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { PreviewOutputCanvas, useStreamStudio, useWorkbenchContext, type HostFeed } from '@lumacast/stream-studio';
import { useNdi } from '../../contexts/app-context';
import { useDisplayOutput, useOutputChannelsStore, type OutputChannel } from '../../contexts/output-channels';
import { useActiveStreamOutputs } from './stream-outputs-wanted';

/** Outputs that go into Stream, as the sources it offers. */
export function useCastFeeds(): readonly HostFeed[] {
  const channels = useOutputChannelsStore((state) => state.channels);
  const streamFeeds = useOutputChannelsStore((state) => state.streamFeeds);
  return useMemo(() => channels.filter(({ destination }) => destination.kind === 'stream')
    .map(({ id, name, input }) => ({ id, name, stream: streamFeeds[id] ?? null, audible: input === 'show-program' })), [channels, streamFeeds]);
}

/** Shows outputs fed by Stream as unavailable while Stream cannot run. */
export function StreamOutputsFailure({ message }: { message: string }) {
  const channels = useActiveStreamOutputs();
  const report = useOutputChannelsStore((state) => state.report);
  useEffect(() => {
    for (const { id } of channels) report(id, { kind: 'unavailable', message });
    return () => { for (const { id } of channels) report(id, null); };
  }, [channels, message, report]);
  return null;
}

/** Runs the outputs fed by Stream's Program or Preview. */
export function StreamOutputs() {
  const { ready, loadingError } = useStreamStudio();
  const channels = useActiveStreamOutputs();
  if (!ready) return loadingError ? <StreamOutputsFailure message={loadingError} /> : null;
  return channels.map((channel) => {
    if (channel.destination.kind === 'ndi') return <NdiOutput key={channel.id} channel={channel} sender={channel.destination.sender} />;
    return channel.input === 'stream-preview' ? <PreviewDisplay key={channel.id} channel={channel} /> : <ProgramDisplay key={channel.id} channel={channel} />;
  });
}

function useCanvasStream(canvasRef: RefObject<HTMLCanvasElement | null>, frameRate: number): MediaStream | null {
  const [stream, setStream] = useState<MediaStream | null>(null);
  useEffect(() => {
    const captured = canvasRef.current?.captureStream(frameRate);
    if (!captured) return;
    setStream(captured);
    return () => {
      for (const track of captured.getTracks()) track.stop();
      setStream(null);
    };
  }, [canvasRef, frameRate]);
  return stream;
}

function ProgramDisplay({ channel }: { channel: OutputChannel }) {
  const { programCanvasRef } = useStreamStudio();
  const { features: { program }, runtime: { project } } = useWorkbenchContext();
  useDisplayOutput(channel, useCanvasStream(programCanvasRef, program.programProject?.output.frameRate ?? project.output.frameRate));
  return null;
}

function PreviewDisplay({ channel }: { channel: OutputChannel }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { runtime: { project } } = useWorkbenchContext();
  useDisplayOutput(channel, useCanvasStream(canvasRef, project.output.frameRate));
  return <PreviewOutputCanvas ref={canvasRef} />;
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

  const { sending, sendOwner, sendErrors } = ndi;
  const blocked = sendOwner !== null && sendOwner !== owner;
  const error = sendErrors.get(owner);
  useEffect(() => {
    if (blocked) report(id, { kind: 'unavailable', message: 'Stream NDI is in use by another output. Stop it to retry.' });
    else if (error) report(id, { kind: 'unavailable', message: error });
    else if (sendOwner === owner && sending) report(id, { kind: 'live' });
    else report(id, null);
  }, [blocked, error, id, owner, report, sendOwner, sending]);
  useEffect(() => () => report(id, null), [id, report]);
  return null;
}
