import { VideoFrameClock } from '../output/video-frame-clock';

/** Coalesces source updates and limits popup drawing to the requested rate. */
export function createPopoutFrameScheduler(popup: Window, frameRate: number, draw: () => void): {
  request(): void;
  reset(): void;
  stop(): void;
} {
  const rate = Number.isFinite(frameRate) && frameRate > 0 ? frameRate : 30;
  let clock = new VideoFrameClock(rate);
  let page = popup.document;
  let frameId: number | null = null;
  let stopped = false;

  const render = (now: number) => {
    frameId = null;
    if (stopped) return;
    if (clock.advance(now) === null) {
      frameId = popup.requestAnimationFrame(render);
      return;
    }
    draw();
  };

  return {
    request() {
      if (!stopped && !popup.closed && frameId === null) frameId = popup.requestAnimationFrame(render);
    },
    reset() {
      // Navigation discards pending animation frames and resets the time origin.
      if (frameId !== null && page === popup.document) popup.cancelAnimationFrame(frameId);
      frameId = null;
      page = popup.document;
      clock = new VideoFrameClock(rate);
    },
    stop() {
      stopped = true;
      if (frameId !== null && !popup.closed && page === popup.document) popup.cancelAnimationFrame(frameId);
      frameId = null;
    },
  };
}
