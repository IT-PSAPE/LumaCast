import { VideoFrameClock } from '../output/video-frame-clock';
import { hasCanvasFrameSubscribers } from './canvas-frames';
import { LiveFrames } from './live-frames';

/** Keep idle previews on the monitor clock. An active high-rate output follows incoming
 * frames, with a deadline for static scenes, stalled sources and animated transitions. */
export function startCompositionClock(
  canvas: HTMLCanvasElement,
  frameRate: number,
  maxFrameRate: number | undefined,
  sending: boolean,
  paint: (missed: number | null, live?: LiveFrames) => void,
): () => void {
  const presentation = new VideoFrameClock(frameRate);
  const thumbnail = maxFrameRate && maxFrameRate > 0 ? new VideoFrameClock(maxFrameRate) : null;
  // Even a 60 fps output can be faster than the monitor hosting the workbench.
  const independent = () => !thumbnail && (sending || hasCanvasFrameSubscribers(canvas));
  const interval = 1000 / frameRate;
  const minimumSpacing = interval / 3;
  let lastInput = -Infinity;
  let lastPaint = -Infinity;
  let frame = 0;
  let timer = 0;
  let stopped = false;
  let live: LiveFrames | undefined;
  const tick = (now: number, incoming = false) => {
    if (stopped) return;
    const active = independent();
    if (incoming && !active) return;
    if (!active && live) {
      live.finishPaint(true);
      live = undefined;
    }
    if (thumbnail?.advance(now) !== null) {
      // Allow a live frame to arrive just before its deadline. Never replay a backlog.
      if (incoming) {
        lastInput = now;
        if (now - lastPaint < minimumSpacing) return;
        presentation.align(now);
      }
      const missed = presentation.advance(now, incoming ? interval * 0.7 : 0);
      if (incoming && missed === null) return;
      if (active && !live) live = new LiveFrames(() => tick(performance.now(), true), frameRate);
      if (!active || missed !== null) {
        lastPaint = now;
        paint(missed, live);
        live?.finishPaint();
      }
    }
    if (stopped) return;
    if (active) {
      window.clearTimeout(timer);
      // Give the next input a bounded window to arrive. A stalled source must never stall a transition.
      const grace = now - lastInput < interval ? Math.min(8, interval * 0.75) : 0;
      // A late timer can land just before the next deadline. While following
      // a live source, let the next input paint first. After two quiet slots
      // return to the original clock so timer rounding cannot accumulate.
      const fallbackSpacing = now - lastInput < interval * 2 ? interval : minimumSpacing;
      const afterPaint = performance.now();
      const wait = Math.max(presentation.delay(afterPaint) + grace, lastPaint + fallbackSpacing - afterPaint);
      timer = window.setTimeout(() => tick(performance.now()), Math.ceil(wait));
    } else frame = requestAnimationFrame(onRefresh);
  };
  const onRefresh = (now: number) => tick(independent() ? performance.now() : now);
  frame = requestAnimationFrame(onRefresh);
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    live?.finishPaint(true);
  };
}
