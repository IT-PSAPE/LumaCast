import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BindingProvider, SceneOutputStage, retainVideoSource, retryLayerVideo, getLayerVideoElement, subscribeToVideoPool, useImageStandby } from '@lumacast/canvas';
import type { NdiGpuOutputApi, NdiGpuSceneSnapshot } from '@lumacast/protocol';
import { projectMediaClockTime, shouldSeekMediaClock } from '@lumacast/playback';
import { SceneVideoPlayback } from '../rendering/scene-video-playback';

declare global { interface Window { ndiGpuApi?: NdiGpuOutputApi } }

const NO_IMAGES: readonly string[] = [];

type LayerVideo = NonNullable<NdiGpuSceneSnapshot['layerVideo']>;

export function synchronizeLayerVideo(element: HTMLVideoElement, video: LayerVideo, nowMs: number): boolean {
  const target = projectMediaClockTime(video, nowMs, element.duration);
  element.loop = video.loop;
  element.playbackRate = video.playbackRate;
  if (element.readyState < HTMLMediaElement.HAVE_METADATA) return false;
  const seek = target !== null && shouldSeekMediaClock(element.currentTime, target, video.playing, video.loop ? element.duration : undefined);
  if (seek) element.currentTime = target;
  if (video.playing && element.paused) void element.play().catch((error) => console.error('[NDI video play]', error));
  else if (!video.playing && !element.paused) element.pause();
  return seek;
}

export function NdiGpuView() {
  const [snapshot, setSnapshot] = useState<NdiGpuSceneSnapshot | null>(null);
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const [redrawVersion, setRedrawVersion] = useState(0);
  useEffect(() => {
    const remove = window.ndiGpuApi?.onScene((next) => setSnapshot((previous) => previous?.revisionId === next.revisionId ? { ...next, scene: previous.scene, binding: previous.binding } : next));
    window.ndiGpuApi?.ready();
    return remove;
  }, []);
  useEffect(() => {
    const resize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useImageStandby(snapshot?.standbyImages ?? NO_IMAGES);
  const video = snapshot?.layerVideo;
  const videoRef = useRef(video);
  // Before the effects below let go of the last source.
  useLayoutEffect(() => {
    videoRef.current = video;
  });
  const videoSrc = video?.src;
  useEffect(() => {
    // Retention options are read from the latest snapshot but only a source change re-retains.
    const current = videoRef.current;
    if (!current) return;
    const handle = retainVideoSource(current.src, { autoplay: false, muted: true, loop: current.loop, playbackRate: current.playbackRate });
    return () => {
      const next = videoRef.current?.src;
      if (next && next !== current.src) handle.handOver(next);
      else handle.release();
    };
  }, [videoSrc]);
  const videoPlaying = video?.playing ?? false;
  useEffect(() => {
    if (videoSrc && videoPlaying) retryLayerVideo(videoSrc);
  }, [videoPlaying, videoSrc]);
  useEffect(() => {
    if (!video) return;
    let element: HTMLVideoElement | null = null;
    const redraw = () => setRedrawVersion((version) => version + 1);
    const synchronize = () => {
      const next = getLayerVideoElement(video.src);
      if (next !== element) {
        element?.removeEventListener('seeked', redraw);
        element = next;
        element?.addEventListener('seeked', redraw);
      }
      if (element) synchronizeLayerVideo(element, video, Date.now());
    };
    // Retaining a source can precede loadeddata. The pool notification applies
    // the most recent playback snapshot as soon as that source becomes usable.
    const unsubscribe = subscribeToVideoPool(synchronize);
    synchronize();
    return () => { unsubscribe(); element?.removeEventListener('seeked', redraw); };
  }, [video]);
  const onDraw = useCallback(() => window.ndiGpuApi?.ready(snapshot?.revisionId), [snapshot?.revisionId]);
  if (!snapshot) return null;
  const stage = <SceneOutputStage scene={snapshot.scene} surface={snapshot.surface === 'program' ? 'ndi-show' : 'ndi-stage'} width={size.width} height={size.height} redrawVersion={redrawVersion} onDraw={onDraw} />;
  return <BindingProvider value={snapshot.binding}>
    {snapshot.surface === 'program'
      ? <SceneVideoPlayback scene={snapshot.scene} surface="ndi-show" audible={false} authoredVideoClocks={snapshot.authoredVideoClocks}>{stage}</SceneVideoPlayback>
      : stage}
  </BindingProvider>;
}
