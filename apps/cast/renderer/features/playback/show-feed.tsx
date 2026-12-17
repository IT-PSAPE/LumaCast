import { useEffect, useMemo, useRef, useState } from 'react';
import { BindingProvider, SceneOutputStage } from '@lumacast/canvas';
import type { RenderScene, SceneSurface } from '@lumacast/composition';
import { NDI_OUTPUT_HEIGHT, NDI_OUTPUT_WIDTH } from '@lumacast/protocol';
import { useShowScene } from '../../contexts/canvas/canvas-context';
import { useDisplayOutput, useOutputChannelsStore, withoutLayers, type OutputChannel } from '../../contexts/output-channels';
import { openProgramAudioFeed } from '../../runtime/ndi-audio-capture';
import { useProgramOutput } from './use-program-output';
import { useProgramBindingValue, useStageBindingValue, useStageScene } from './use-stage-scene';

const FRAME_RATE = 30;
// A still slide never repaints, and a page that joins a capture late would stay black until it did.
const STILL_REPAINT_MS = 1000;

/** One Show feed drawn off screen for a channel that goes to a display or into Stream. NDI has its own route in main. */
export function ShowFeedOutput({ channel }: { channel: OutputChannel }) {
  if (channel.input === 'show-preview') return <PreviewFeed channel={channel} />;
  if (channel.input === 'show-stage') return <StageFeed channel={channel} />;
  return <ProgramFeed channel={channel} />;
}

function ProgramFeed({ channel }: { channel: OutputChannel }) {
  const { scene } = useProgramOutput();
  const binding = useProgramBindingValue();
  const visible = useMemo(() => withoutLayers(scene, channel.hiddenLayers), [channel.hiddenLayers, scene]);
  return <BindingProvider value={binding}><FeedCanvas channel={channel} scene={visible} surface="show" /></BindingProvider>;
}

function PreviewFeed({ channel }: { channel: OutputChannel }) {
  const scene = useShowScene();
  const binding = useProgramBindingValue();
  return <BindingProvider value={binding}><FeedCanvas channel={channel} scene={scene} surface="monitor" /></BindingProvider>;
}

function StageFeed({ channel }: { channel: OutputChannel }) {
  const scene = useStageScene();
  const binding = useStageBindingValue();
  return <BindingProvider value={binding}><FeedCanvas channel={channel} scene={scene} surface="stage" /></BindingProvider>;
}

function FeedCanvas({ channel, scene, surface }: { channel: OutputChannel; scene: RenderScene; surface: SceneSurface }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [redrawVersion, setRedrawVersion] = useState(0);
  const [stream, setStream] = useState<MediaStream | null>(null);

  useEffect(() => {
    const canvas = hostRef.current?.querySelector('canvas');
    if (!canvas) return;
    const captured = canvas.captureStream(FRAME_RATE);
    setStream(captured);
    const repaint = window.setInterval(() => setRedrawVersion((version) => version + 1), STILL_REPAINT_MS);
    return () => {
      window.clearInterval(repaint);
      for (const track of captured.getTracks()) track.stop();
      setStream(null);
    };
  }, []);

  useDisplayOutput(channel, stream);
  useStreamFeed(channel, stream);

  return (
    <div ref={hostRef} aria-hidden="true" className="pointer-events-none fixed -left-px -top-px size-px overflow-hidden opacity-0">
      <SceneOutputStage scene={scene} surface={surface} width={NDI_OUTPUT_WIDTH} height={NDI_OUTPUT_HEIGHT} pixelRatio={1} redrawVersion={redrawVersion} />
    </div>
  );
}

/** Offers the picture, and Program's sound, to Stream. */
function useStreamFeed({ id, destination, input }: OutputChannel, picture: MediaStream | null): void {
  const setStreamFeed = useOutputChannelsStore((state) => state.setStreamFeed);
  const report = useOutputChannelsStore((state) => state.report);
  const enabled = destination.kind === 'stream';
  const audible = input === 'show-program';

  useEffect(() => {
    if (!enabled || !picture) return;
    let closed = false;
    let closeAudio: (() => void) | null = null;
    const offer = (audioTracks: readonly MediaStreamTrack[]) => {
      setStreamFeed(id, new MediaStream([...picture.getVideoTracks(), ...audioTracks]));
      report(id, { kind: 'live' });
    };
    if (!audible) offer([]);
    else void openProgramAudioFeed().then((audio) => {
      if (closed) { audio?.close(); return; }
      closeAudio = audio?.close ?? null;
      offer(audio?.stream.getAudioTracks() ?? []);
    });
    return () => {
      closed = true;
      closeAudio?.();
      setStreamFeed(id, null);
      report(id, null);
    };
  }, [audible, enabled, id, picture, report, setStreamFeed]);
}
