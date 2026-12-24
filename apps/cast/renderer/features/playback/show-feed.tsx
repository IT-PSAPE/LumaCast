import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BindingProvider, SceneOutputStage } from '@lumacast/canvas';
import type { RenderScene, SceneSurface } from '@lumacast/composition';
import { NDI_OUTPUT_HEIGHT, NDI_OUTPUT_WIDTH } from '@lumacast/protocol';
import { useShowScene } from '../../contexts/canvas/canvas-context';
import { useDisplayOutput, useOutputChannelsStore, withoutLayers, type OutputChannel } from '../../contexts/output-channels';
import { openProgramAudioFeed } from '../../runtime/ndi-audio-capture';
import { useProgramOutput } from './use-program-output';
import { useLiveBindingValue, useProgramBindingValue, useStageBindingValue, useStageScene } from './use-stage-scene';

// A still slide never repaints, and a page that joins a capture late would stay black until it did.
const STILL_REPAINT_MS = 1000;
const AUDIO_RETRY_MS = 5000;

/** One Show feed drawn off screen for a channel that goes to a display or into Stream. NDI has its own route in main. */
export function ShowFeedOutput({ channel }: { channel: OutputChannel }) {
  if (channel.input === 'show-preview') return <PreviewFeed channel={channel} />;
  if (channel.input === 'show-stage') return <StageFeed channel={channel} />;
  return <ProgramFeed channel={channel} />;
}

function ProgramFeed({ channel }: { channel: OutputChannel }) {
  const { scene } = useProgramOutput();
  const visible = useMemo(() => withoutLayers(scene, channel.hiddenLayers), [channel.hiddenLayers, scene]);
  const binding = useProgramBindingValue(visible);
  return <BindingProvider value={binding}><FeedCanvas channel={channel} scene={visible} surface="show" /></BindingProvider>;
}

function PreviewFeed({ channel }: { channel: OutputChannel }) {
  const scene = useShowScene();
  const binding = useLiveBindingValue(scene);
  return <BindingProvider value={binding}><FeedCanvas channel={channel} scene={scene} surface="monitor" /></BindingProvider>;
}

function StageFeed({ channel }: { channel: OutputChannel }) {
  const scene = useStageScene();
  const binding = useStageBindingValue(scene);
  return <BindingProvider value={binding}><FeedCanvas channel={channel} scene={scene} surface="stage" /></BindingProvider>;
}

function FeedCanvas({ channel, scene, surface }: { channel: OutputChannel; scene: RenderScene; surface: SceneSurface }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mirror = useRef<(() => void) | null>(null);
  const present = useCallback((canvas: HTMLCanvasElement) => {
    canvasRef.current = canvas;
    mirror.current?.();
  }, []);
  const subscribe = useCallback((_canvas: HTMLCanvasElement, draw: () => void) => {
    mirror.current = draw;
    return () => { mirror.current = null; };
  }, []);
  const [redrawVersion, setRedrawVersion] = useState(0);
  const [stream, setStream] = useState<MediaStream | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || channel.destination.kind !== 'stream') return;
    // Let each new Konva paint drive the feed, including high-rate video.
    const captured = canvas.captureStream();
    setStream(captured);
    const repaint = window.setInterval(() => setRedrawVersion((version) => version + 1), STILL_REPAINT_MS);
    return () => {
      window.clearInterval(repaint);
      for (const track of captured.getTracks()) track.stop();
      setStream(null);
    };
  }, [channel.destination.kind]);

  useDisplayOutput(channel, canvasRef, subscribe);
  useStreamFeed(channel, stream);

  return (
    <div aria-hidden="true" className="pointer-events-none fixed -left-px -top-px size-px overflow-hidden opacity-0">
      <SceneOutputStage onFrame={present} scene={scene} surface={surface} width={NDI_OUTPUT_WIDTH} height={NDI_OUTPUT_HEIGHT} pixelRatio={1} redrawVersion={redrawVersion} />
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
    let retry: number | null = null;
    let videoOnlyOffered = false;
    const offer = (audioTracks: readonly MediaStreamTrack[]) => {
      setStreamFeed(id, new MediaStream([...picture.getVideoTracks(), ...audioTracks]));
    };
    function audioUnavailable() {
      if (closed) return;
      // Keep the picture available without claiming that its sound is live.
      // Avoid replacing the stream on each retry while it remains video-only.
      if (!videoOnlyOffered) {
        offer([]);
        videoOnlyOffered = true;
        report(id, { kind: 'unavailable', message: 'The picture is live, but program audio is unavailable. Retrying automatically.' });
      }
      if (retry === null) retry = window.setTimeout(() => { void connectAudio(); }, AUDIO_RETRY_MS);
    }
    async function connectAudio() {
      retry = null;
      let invalidated = false;
      const onUnavailable = () => {
        if (invalidated) return;
        invalidated = true;
        if (closed) return;
        closeAudio?.();
        closeAudio = null;
        audioUnavailable();
      };
      let audio: Awaited<ReturnType<typeof openProgramAudioFeed>>;
      try {
        audio = await openProgramAudioFeed(onUnavailable);
      } catch {
        audioUnavailable();
        return;
      }
      if (closed || invalidated) { audio?.close(); return; }
      const tracks = audio?.stream.getAudioTracks().filter((track) => track.readyState !== 'ended') ?? [];
      if (!audio || tracks.length === 0) {
        audio?.close();
        audioUnavailable();
        return;
      }
      const connected = audio;
      for (const track of tracks) track.addEventListener('ended', onUnavailable);
      closeAudio = () => {
        for (const track of tracks) track.removeEventListener('ended', onUnavailable);
        connected.close();
      };
      videoOnlyOffered = false;
      offer(tracks);
      report(id, { kind: 'live' });
    }
    if (!audible) {
      offer([]);
      report(id, { kind: 'live' });
    } else {
      void connectAudio();
    }
    return () => {
      closed = true;
      if (retry !== null) window.clearTimeout(retry);
      closeAudio?.();
      setStreamFeed(id, null);
      report(id, null);
    };
  }, [audible, enabled, id, picture, report, setStreamFeed]);
}
