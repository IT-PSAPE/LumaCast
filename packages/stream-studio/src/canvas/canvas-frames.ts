import type { StreamOutputConfiguration, StreamSource } from '@lumacast/stream-model';

type FrameListener = (directTrack?: MediaStreamTrack, missed?: number, frameRate?: number) => void;
const failures = new WeakSet<FrameListener>();
const listeners = new WeakMap<HTMLCanvasElement, Set<FrameListener>>();

/** Mirrors sample the finished composition in the same paint, without polling or queuing copies. */
export function subscribeToCanvasFrames(canvas: HTMLCanvasElement, listener: FrameListener): () => void {
  let subscribers = listeners.get(canvas);
  if (!subscribers) {
    subscribers = new Set();
    listeners.set(canvas, subscribers);
  }
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}

export function hasCanvasFrameSubscribers(canvas: HTMLCanvasElement): boolean {
  return Boolean(listeners.get(canvas)?.size);
}

/** Only a single unmodified, edge-to-edge capture can replace the composition on a local display. */
export function canMirrorCapture(sources: readonly StreamSource[], output: Pick<StreamOutputConfiguration, 'baseWidth' | 'baseHeight' | 'width' | 'height'>): boolean {
  if (sources.length !== 1 || output.width * output.baseHeight !== output.height * output.baseWidth) return false;
  const { kind, crop, transform, filters, chromaKey } = sources[0];
  // NDI tracks are generated. A copy of one reports a measured rate that drifts across the output rate, which would
  // keep switching the display between the track and the composition.
  return (kind === 'display' || kind === 'window' || kind === 'camera' || kind === 'host-feed')
    && transform.x === 0 && transform.y === 0 && !transform.rotation
    && transform.width === output.baseWidth && transform.height === output.baseHeight
    && !crop?.left && !crop?.top && !crop?.right && !crop?.bottom && !chromaKey?.enabled
    && (filters?.opacity ?? 100) === 100 && (filters?.brightness ?? 100) === 100
    && (filters?.contrast ?? 100) === 100 && (filters?.saturation ?? 100) === 100 && !filters?.blur;
}

export function publishCanvasFrame(canvas: HTMLCanvasElement, capture?: HTMLVideoElement, rate = 0, missed = 0): void {
  const subscribers = listeners.get(canvas);
  if (!subscribers?.size) return;
  let direct: MediaStreamTrack | undefined;
  const stream = capture?.srcObject;
  if (stream && 'getVideoTracks' in stream && capture.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    && capture.videoWidth > 0 && capture.videoHeight > 0 && !capture.ended && !capture.paused) {
    const tracks = stream.getVideoTracks();
    const track = tracks[0];
    if (tracks.length === 1 && track.readyState === 'live' && track.enabled && !track.muted) {
      const captureRate = track.getSettings?.().frameRate;
      // A generated track reports a nominal rate even if the producer writes faster.
      if (!('writable' in track) && captureRate && captureRate <= rate + 0.01) direct = track;
    }
  }
  for (const listener of subscribers) {
    try { listener(direct, missed, rate); failures.delete(listener); }
    catch (error) {
      // A torn-down popup must not interrupt other outputs or the next Program paint.
      if (!failures.has(listener)) console.error('[stream] Canvas subscriber failed', error);
      failures.add(listener);
    }
  }
}
