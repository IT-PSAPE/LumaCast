import { VideoFrameClock } from '../output/video-frame-clock';
import { hasCanvasFrameSubscribers } from './canvas-frames';
import { LiveFrames } from './live-frames';

/** Enough to keep a parked Program current for the moment a monitor shows it again. */
const PARKED_FRAME_RATE = 10;

/** How many thumbnails share each step of the thumbnail interval; six steps are one per refresh at 60 Hz and 10 fps. */
const thumbnailPhases = [0, 0, 0, 0, 0, 0];

/** Scenes mount together, so their thumbnails would otherwise all draw full-size video in the same refresh. */
function claimThumbnailPhase(): number {
  const phase = thumbnailPhases.indexOf(Math.min(...thumbnailPhases));
  thumbnailPhases[phase] += 1;
  return phase;
}

/** Program stays mounted off screen while its monitor is elsewhere. */
export function isParked(canvas: HTMLCanvasElement): boolean {
  return canvas.closest('.program-offscreen') !== null;
}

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
  const phase = thumbnail ? claimThumbnailPhase() : 0;
  // The first paint is immediate; pretending it came earlier moves only the ones after it.
  let phaseOffset = maxFrameRate ? (1000 / maxFrameRate) * (phase / thumbnailPhases.length) : 0;
  const parked = new VideoFrameClock(PARKED_FRAME_RATE);
  // Even a 60 fps output can be faster than the monitor hosting the workbench.
  const independent = () => !thumbnail && (sending || hasCanvasFrameSubscribers(canvas));
  const interval = 1000 / frameRate;
  const minimumSpacing = interval / 3;
  let lastInput = -Infinity;
  let inputSpan = 1;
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
    const due = thumbnail?.advance(now - phaseOffset) !== null;
    phaseOffset = 0;
    if (due) {
      // Allow a live frame to arrive just before its deadline. Never replay a backlog.
      if (incoming) {
        lastInput = now;
        if (now - lastPaint < minimumSpacing) return;
        presentation.align(now);
      }
      const missed = presentation.advance(now, incoming ? interval * 0.7 : 0);
      if (incoming && missed === null) return;
      if (active && !live) live = new LiveFrames((span) => { inputSpan = span; tick(performance.now(), true); }, frameRate);
      // Off screen with no output reading it, the canvas only has to stay recent. An output shows as `active`.
      const resting = !active && !thumbnail && isParked(canvas) && parked.advance(now) === null;
      if (!resting && (!active || missed !== null)) {
        lastPaint = now;
        live?.beginPaint(1 + (missed ?? 0));
        paint(missed, live);
        live?.finishPaint();
      }
    }
    if (stopped) return;
    if (active) {
      window.clearTimeout(timer);
      // Give the next input a bounded window to arrive. A stalled source must never stall a transition.
      const sinceInput = now - lastInput;
      const expected = sinceInput < interval * inputSpan && sinceInput > interval * (inputSpan - 1.5);
      const grace = expected ? Math.min(8, interval * 0.75) : 0;
      // A late timer can land just before the next deadline. While following
      // a live source, let the next input paint first. After two quiet slots
      // return to the original clock so timer rounding cannot accumulate.
      const fallbackSpacing = sinceInput < interval * 2 ? interval : minimumSpacing;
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
    if (thumbnail) thumbnailPhases[phase] -= 1;
  };
}
