// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepRefreshSteady } from '../../../apps/cast/renderer/runtime/steady-refresh';

/** Stands in for the window's refresh and a video's own frame callback, both of which stall with the window. */
class Screen {
  everyMs = 16;
  /** A paused video has no new picture, whatever the refresh does. */
  newPictures = true;
  private next = 1;
  private readonly paints = new Map<number, FrameRequestCallback>();
  private readonly pictures = new Map<number, VideoFrameRequestCallback>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  readonly request = (callback: FrameRequestCallback) => { this.paints.set(this.next, callback); return this.next++; };
  readonly cancel = (id: number) => { this.paints.delete(id); };
  readonly requestPicture = (callback: VideoFrameRequestCallback) => { this.pictures.set(this.next, callback); return this.next++; };
  readonly cancelPicture = (id: number) => { this.pictures.delete(id); };

  refreshEvery(ms: number): void {
    this.everyMs = ms;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const now = performance.now();
      const [paints, pictures] = [[...this.paints.values()], this.newPictures ? [...this.pictures.values()] : []];
      this.paints.clear();
      if (this.newPictures) this.pictures.clear();
      for (const picture of pictures) picture(now, { presentedFrames: frames } as VideoFrameCallbackMetadata);
      for (const paint of paints) paint(now);
      this.refreshEvery(this.everyMs);
    }, ms);
  }
  get waiting(): number { return this.paints.size; }
  off(): void { clearTimeout(this.timer); }
}

let frames = 0;
let screen: Screen;
let undo: () => void;
const original = { request: window.requestAnimationFrame, cancel: window.cancelAnimationFrame };

beforeEach(() => {
  vi.useFakeTimers();
  frames = 0;
  screen = new Screen();
  window.requestAnimationFrame = screen.request;
  window.cancelAnimationFrame = screen.cancel;
  Object.assign(HTMLVideoElement.prototype, {
    requestVideoFrameCallback: screen.requestPicture, cancelVideoFrameCallback: screen.cancelPicture,
    getVideoPlaybackQuality: () => ({ totalVideoFrames: frames }),
  });
  screen.refreshEvery(16);
  undo = keepRefreshSteady();
});

afterEach(() => {
  undo();
  screen.off();
  window.requestAnimationFrame = original.request;
  window.cancelAnimationFrame = original.cancel;
  vi.useRealTimers();
});

function countPaints(): { count: number } {
  const seen = { count: 0 };
  const paint = () => { seen.count += 1; window.requestAnimationFrame(paint); };
  window.requestAnimationFrame(paint);
  return seen;
}

function within(ms: number, seen: { count: number }): number {
  const before = seen.count;
  vi.advanceTimersByTime(ms);
  return seen.count - before;
}

describe('a window whose refresh stalls', () => {
  it('leaves a steady refresh alone', () => {
    const seen = countPaints();
    expect(within(1_600, seen)).toBeGreaterThanOrEqual(99);
    expect(within(1_600, seen)).toBeLessThanOrEqual(100);
    expect(screen.waiting).toBe(1);
  });

  it('keeps painting while it refreshes once a second, and follows the refresh again afterwards', () => {
    const seen = countPaints();
    vi.advanceTimersByTime(500);
    screen.refreshEvery(1_000);
    vi.advanceTimersByTime(400);
    expect(within(10_000, seen)).toBeGreaterThanOrEqual(580);
    expect(screen.waiting).toBeLessThanOrEqual(2);
    screen.refreshEvery(16);
    vi.advanceTimersByTime(200);
    const again = within(1_600, seen);
    expect(again).toBeGreaterThanOrEqual(99);
    expect(again).toBeLessThanOrEqual(100);
  });

  it('is not taken for steady when several paints share one refresh', () => {
    const [first, second] = [countPaints(), countPaints()];
    screen.refreshEvery(1_000);
    vi.advanceTimersByTime(3_000);
    expect(within(5_000, first)).toBeGreaterThanOrEqual(290);
    expect(within(5_000, second)).toBeGreaterThanOrEqual(290);
  });

  it('draws each new picture of a video once, also when nothing else is painting', () => {
    const video = document.createElement('video');
    Object.defineProperty(video, 'paused', { get: () => false });
    const seen = { count: 0 };
    const draw = () => { seen.count += 1; video.requestVideoFrameCallback(draw); };
    video.requestVideoFrameCallback(draw);
    screen.refreshEvery(1_000);
    vi.advanceTimersByTime(2_500);
    const decoding = setInterval(() => { frames += 1; }, 1000 / 30);
    const drawn = within(10_000, seen);
    clearInterval(decoding);
    // Once a second the window's own refresh may add one.
    expect(drawn).toBeGreaterThanOrEqual(290);
    expect(drawn).toBeLessThanOrEqual(311);
    const paused = within(5_000, seen);
    expect(paused).toBeLessThanOrEqual(6);
  });

  it('draws the last picture, which shows only after the count has stopped, and then rests', () => {
    const video = document.createElement('video');
    let position = 0;
    Object.defineProperties(video, { currentTime: { get: () => position }, paused: { get: () => true } });
    const drawn: number[] = [];
    const draw = () => { drawn.push(position); video.requestVideoFrameCallback(draw); };
    video.requestVideoFrameCallback(draw);
    countPaints();
    screen.refreshEvery(1_000_000);
    vi.advanceTimersByTime(1_000);
    frames += 1;
    vi.advanceTimersByTime(50);
    position = 5;
    vi.advanceTimersByTime(3_000);
    expect(drawn).toEqual([0, 5]);
  });

  it('lets a window rest while its videos are paused', () => {
    const video = document.createElement('video');
    screen.newPictures = false;
    video.requestVideoFrameCallback(vi.fn());
    const asked = vi.spyOn(window, 'requestAnimationFrame');
    vi.advanceTimersByTime(1_000);
    expect(asked).not.toHaveBeenCalled();
    Object.defineProperty(video, 'paused', { get: () => false });
    vi.advanceTimersByTime(400);
    expect(asked).toHaveBeenCalled();
    asked.mockRestore();
  });

  it('runs nothing that was cancelled, and the rest when one throws', () => {
    const report = vi.fn();
    vi.stubGlobal('reportError', report);
    const video = document.createElement('video');
    const [cancelled, last, picture] = [vi.fn(), vi.fn(), vi.fn()];
    screen.refreshEvery(1_000);
    countPaints();
    vi.advanceTimersByTime(500);
    window.requestAnimationFrame(() => { window.cancelAnimationFrame(id); throw new Error('broken'); });
    const id = window.requestAnimationFrame(cancelled);
    window.requestAnimationFrame(last);
    video.cancelVideoFrameCallback(video.requestVideoFrameCallback(picture));
    frames += 1;
    vi.advanceTimersByTime(3_000);
    expect(cancelled).not.toHaveBeenCalled();
    expect(picture).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
