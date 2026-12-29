import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BindingProvider, SceneOutputStage } from '@lumacast/canvas';
import type { RenderScene, SceneSurface } from '@lumacast/composition';
import { NDI_OUTPUT_HEIGHT, NDI_OUTPUT_WIDTH } from '@lumacast/protocol';
import { useShowScene } from '../../contexts/canvas/canvas-context';
import { useDisplayOutput, useOutputChannelsStore, withoutLayers, type ShowPicture } from '../../contexts/output-channels';
import { openProgramAudioFeed } from '../../runtime/ndi-audio-capture';
import { useProgramOutput } from './use-program-output';
import { useLiveBindingValue, useProgramBindingValue, useStageBindingValue, useStageScene } from './use-stage-scene';

// A still slide never repaints, and a page that joins a capture late would stay black until it did.
const STILL_REPAINT_MS = 1000;
const AUDIO_RETRY_MS = 5000;

/** One Show picture drawn off screen for a display or for a source in Stream. NDI has its own route in main. */
export function ShowFeedOutput({ picture }: { picture: ShowPicture }) {
  if (picture.input === 'show-preview') return <PreviewFeed picture={picture} />;
  if (picture.input === 'show-stage') return <StageFeed picture={picture} />;
  return <ProgramFeed picture={picture} />;
}

function ProgramFeed({ picture }: { picture: ShowPicture }) {
  const { scene } = useProgramOutput();
  const visible = useMemo(() => withoutLayers(scene, picture.hiddenLayers), [picture.hiddenLayers, scene]);
  const binding = useProgramBindingValue(visible);
  return <BindingProvider value={binding}><FeedCanvas picture={picture} scene={visible} surface="show" /></BindingProvider>;
}

function PreviewFeed({ picture }: { picture: ShowPicture }) {
  const scene = useShowScene();
  const binding = useLiveBindingValue(scene);
  return <BindingProvider value={binding}><FeedCanvas picture={picture} scene={scene} surface="monitor" /></BindingProvider>;
}

function StageFeed({ picture }: { picture: ShowPicture }) {
  const scene = useStageScene();
  const binding = useStageBindingValue(scene);
  return <BindingProvider value={binding}><FeedCanvas picture={picture} scene={scene} surface="stage" /></BindingProvider>;
}

function FeedCanvas({ picture, scene, surface }: { picture: ShowPicture; scene: RenderScene; surface: SceneSurface }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const paintedAt = useRef(-Infinity);
  const mirror = useRef<(() => void) | null>(null);
  const present = useCallback((canvas: HTMLCanvasElement) => {
    canvasRef.current = canvas;
    paintedAt.current = performance.now();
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
    if (!canvas || picture.destination.kind !== 'stream') return;
    // Let each new Konva paint drive the feed, including high-rate video.
    const captured = canvas.captureStream();
    setStream(captured);
    // A picture that moves needs none of these, and one more between its frames would be shown in place of the next.
    const repaint = window.setInterval(() => {
      if (performance.now() - paintedAt.current >= STILL_REPAINT_MS / 2) setRedrawVersion((version) => version + 1);
    }, STILL_REPAINT_MS);
    return () => {
      window.clearInterval(repaint);
      for (const track of captured.getTracks()) track.stop();
      setStream(null);
    };
  }, [picture.destination.kind]);

  useDisplayOutput(picture, canvasRef, subscribe);
  useStreamFeed(picture, stream);

  return (
    <div aria-hidden="true" className="pointer-events-none fixed -left-px -top-px size-px overflow-hidden opacity-0">
      <SceneOutputStage onFrame={present} scene={scene} surface={surface} width={NDI_OUTPUT_WIDTH} height={NDI_OUTPUT_HEIGHT} pixelRatio={1} redrawVersion={redrawVersion} />
    </div>
  );
}

/** Offers the picture, and Program's sound, to Stream. */
function useStreamFeed({ id, destination, input }: ShowPicture, video: MediaStream | null): void {
  const setStreamFeed = useOutputChannelsStore((state) => state.setStreamFeed);
  const enabled = destination.kind === 'stream';
  const audible = input === 'show-program';

  useEffect(() => {
    if (!enabled || !video) return;
    let closed = false;
    let closeAudio: (() => void) | null = null;
    let retry: number | null = null;
    let videoOnlyOffered = false;
    const offer = (audioTracks: readonly MediaStreamTrack[], warning?: string) => {
      setStreamFeed(id, { stream: new MediaStream([...video.getVideoTracks(), ...audioTracks]), ...(warning && { warning }) });
    };
    function audioUnavailable() {
      if (closed) return;
      // Keep the picture available without claiming that its sound is live.
      // Avoid replacing the stream on each retry while it remains video-only.
      if (!videoOnlyOffered) {
        offer([], 'The picture is live, but program audio is unavailable. Retrying automatically.');
        videoOnlyOffered = true;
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
    }
    if (audible) void connectAudio(); else offer([]);
    return () => {
      closed = true;
      if (retry !== null) window.clearTimeout(retry);
      closeAudio?.();
      setStreamFeed(id, null);
    };
  }, [audible, enabled, id, setStreamFeed, video]);
}
