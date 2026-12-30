/** Well past a slow frame, and short enough that viewers see at most a brief hold. */
const STALL_MS = 150;
const STEP_MS = 1000 / 60;
/** Longer than any picture stays while a video plays. */
const SETTLE_MS = 100;

type Paint = { callback: FrameRequestCallback; since: number };
type Picture = { callback: VideoFrameRequestCallback; frames: number; position: number; since: number };

const framesOf = (video: HTMLVideoElement) => video.getVideoPlaybackQuality().totalVideoFrames;

/**
 * Show, NDI and Stream draw when the window refreshes. Windows refreshes a minimised window once a second, whatever
 * `backgroundThrottling` says, and every output would drop to that rate. While the refresh stalls, a timer runs what
 * waits for it. Videos keep decoding, so their own count says when there is a new picture to draw.
 *
 * Must run before Konva loads, which keeps the `requestAnimationFrame` it finds. Returns a function that undoes it.
 */
export function keepRefreshSteady(): () => void {
  const { requestAnimationFrame: request, cancelAnimationFrame: cancel } = window;
  const video = HTMLVideoElement.prototype;
  const { requestVideoFrameCallback: requestPicture, cancelVideoFrameCallback: cancelPicture } = video;
  const paints = new Map<number, Paint>();
  const pictures = new Map<HTMLVideoElement, Map<number, Picture>>();
  let stalled = false;
  let refreshedAt = -Infinity;
  let due = 0;
  let timer = 0;

  function refreshed(at: number): void {
    // Everything that waited for one refresh gets the same time.
    if (at === refreshedAt) return;
    if (at - refreshedAt < STALL_MS) stalled = false;
    refreshedAt = at;
  }

  function lookForRefresh(): void {
    request.call(window, (at) => {
      refreshed(at);
      if (stalled) lookForRefresh();
    });
  }

  function watch(): void {
    if (!timer) timer = window.setTimeout(check, stalled ? Math.max(0, due - performance.now()) : STALL_MS);
  }

  function check(): void {
    timer = 0;
    const now = performance.now();
    const oldest = paints.values().next().value;
    if (!stalled && oldest && now - Math.max(oldest.since, refreshedAt) >= STALL_MS) {
      stalled = true;
      due = now;
      lookForRefresh();
    }
    // A paused video also waits for a picture, so only a missing refresh says that the window has stalled.
    if (!stalled && !oldest && [...pictures.keys()].some((element) => !element.paused)) window.requestAnimationFrame(() => undefined);
    if (stalled) {
      due = Math.max(due + STEP_MS, now);
      runPaints(now);
      runPictures(now);
    }
    if (paints.size > 0 || pictures.size > 0) watch();
  }

  function run(callback: () => void): void {
    // One that throws must not take the others with it.
    try { callback(); } catch (error) { reportError(error); }
  }

  function runPaints(now: number): void {
    for (const [id, { callback }] of [...paints]) {
      // An earlier one may have cancelled it.
      if (!paints.delete(id)) continue;
      cancel.call(window, id);
      run(() => callback(now));
    }
  }

  function runPictures(now: number): void {
    for (const [element, waiting] of [...pictures]) {
      const frames = framesOf(element);
      for (const [id, { callback, frames: seen, position, since }] of [...waiting]) {
        // Pictures are counted a little before they show, so the last ones of a video come after the count has stopped.
        const settled = now - since >= SETTLE_MS && element.currentTime !== position;
        if ((frames === seen && !settled) || !forget(element, id)) continue;
        cancelPicture.call(element, id);
        run(() => callback(now, {
          presentationTime: now, expectedDisplayTime: now, mediaTime: element.currentTime,
          width: element.videoWidth, height: element.videoHeight, presentedFrames: frames,
        }));
      }
    }
  }

  function forget(element: HTMLVideoElement, id: number): boolean {
    const waiting = pictures.get(element);
    if (!waiting?.delete(id)) return false;
    if (waiting.size === 0) pictures.delete(element);
    return true;
  }

  window.requestAnimationFrame = (callback) => {
    const id = request.call(window, (at) => {
      refreshed(at);
      if (paints.delete(id)) callback(at);
    });
    paints.set(id, { callback, since: performance.now() });
    watch();
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    paints.delete(id);
    cancel.call(window, id);
  };
  video.requestVideoFrameCallback = function (this: HTMLVideoElement, callback) {
    const id = requestPicture.call(this, (now, metadata) => {
      if (forget(this, id)) callback(now, metadata);
    });
    const waiting = pictures.get(this) ?? new Map<number, Picture>();
    waiting.set(id, { callback, frames: framesOf(this), position: this.currentTime, since: performance.now() });
    pictures.set(this, waiting);
    watch();
    return id;
  };
  video.cancelVideoFrameCallback = function (this: HTMLVideoElement, id) {
    forget(this, id);
    cancelPicture.call(this, id);
  };

  return () => {
    window.clearTimeout(timer);
    window.requestAnimationFrame = request;
    window.cancelAnimationFrame = cancel;
    video.requestVideoFrameCallback = requestPicture;
    video.cancelVideoFrameCallback = cancelPicture;
  };
}
