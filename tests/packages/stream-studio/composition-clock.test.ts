// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StreamSource } from '@lumacast/stream-model';
import { canMirrorCapture, publishCanvasFrame, subscribeToCanvasFrames } from '../../../packages/stream-studio/src/canvas/canvas-frames';
import { startCompositionClock } from '../../../packages/stream-studio/src/canvas/composition-clock';
import { LiveFrames } from '../../../packages/stream-studio/src/canvas/live-frames';
import { setTrackFrameRate } from '../../../packages/stream-studio/src/canvas/track-frame-rate';
import { sourceRenderList } from '../../../packages/stream-studio/src/canvas/source-render-list';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function capture() {
  const track = { readyState: 'live', enabled: true, muted: false, getSettings: () => ({ frameRate: 60 }), stop: vi.fn() };
  const video = {
    paused: false, ended: false, readyState: 3, videoWidth: 1920, videoHeight: 1080,
    srcObject: { getVideoTracks: () => [track] },
  } as unknown as HTMLVideoElement;
  return { track, video };
}

describe('direct display eligibility', () => {
  const output = { width: 1920, height: 1080, baseWidth: 1920, baseHeight: 1080 };
  const source = {
    id: '1', kind: 'display', visible: true,
    transform: { x: 0, y: 0, width: 1920, height: 1080 },
  } as StreamSource;
  it('preserves the scene whenever any other source or effect would change pixels', () => {
    expect(canMirrorCapture([source], output)).toBe(true);
    expect(canMirrorCapture([{ ...source, kind: 'ndi' }], output)).toBe(true);
    expect(canMirrorCapture([source, source], output)).toBe(false);
    expect(canMirrorCapture([source], { ...output, width: 1440 })).toBe(false);
    for (const edit of [
      { kind: 'media' }, { crop: { right: 1 } }, { filters: { saturation: 90 } }, { filters: { blur: 1 } },
      { filters: { opacity: 20 } }, { chromaKey: { enabled: true } }, { transform: { ...source.transform, rotation: 30 } },
      { transform: { ...source.transform, x: 8 } }, { transform: { ...source.transform, height: 800 } },
    ]) expect(canMirrorCapture([{ ...source, ...edit } as StreamSource], output)).toBe(false);
  });

  it('reuses the render plan only while the immutable scene is unchanged', () => {
    const sources = [source, { ...source, visible: false }];
    const plan = sourceRenderList(sources);
    expect(plan).toHaveLength(1);
    expect(plan[0].filter).toBe('none');
    expect(sourceRenderList(sources)).toBe(plan);
    const changed = { ...source, filters: { brightness: 80 } } as StreamSource;
    expect(sourceRenderList([changed])[0].filter).toBe('brightness(80%)');
  });

  it('isolates a failed subscriber from the next subscriber and frame', () => {
    const canvas = document.createElement('canvas');
    const failure = vi.fn().mockImplementationOnce(() => { throw new Error('Context lost'); })
      .mockImplementationOnce(() => { throw new Error('Context still unavailable'); });
    const display = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    subscribeToCanvasFrames(canvas, failure);
    const stop = subscribeToCanvasFrames(canvas, display);
    publishCanvasFrame(canvas);
    publishCanvasFrame(canvas);
    publishCanvasFrame(canvas);
    expect(display).toHaveBeenCalledTimes(3);
    expect(failure).toHaveBeenCalledTimes(3);
    expect(console.error).toHaveBeenCalledOnce();
    stop();
  });

  it('uses the canvas for faster, unknown, muted or inactive tracks and detaches independently', () => {
    const canvas = document.createElement('canvas');
    const { video, track } = capture();
    const first = vi.fn();
    const second = vi.fn();
    const detach = subscribeToCanvasFrames(canvas, first);
    const stop = subscribeToCanvasFrames(canvas, second);
    publishCanvasFrame(canvas, video, 60, 2);
    expect(first).toHaveBeenCalledWith(track, 2, 60);
    expect(second).toHaveBeenCalledWith(track, 2, 60);
    detach();
    // A 60 fps source stays direct on a display while a 30 fps stream takes the composition.
    publishCanvasFrame(canvas, video, 30);
    expect(second).toHaveBeenLastCalledWith(track, 0, 30);
    second.mockClear();
    track.getSettings = () => ({ frameRate: 120 });
    publishCanvasFrame(canvas, video, 60);
    track.getSettings = () => ({ frameRate: 60 });
    track.muted = true;
    publishCanvasFrame(canvas, video, 60);
    track.muted = false;
    track.enabled = false;
    publishCanvasFrame(canvas, video, 60);
    track.enabled = true;
    Object.assign(track, { writable: {} });
    publishCanvasFrame(canvas, video, 60);
    Reflect.deleteProperty(track, 'writable');
    track.getSettings = () => ({ frameRate: 0 });
    publishCanvasFrame(canvas, video, 120);
    stop();
    publishCanvasFrame(canvas);
    expect(first).toHaveBeenCalledOnce();
    expect(second.mock.calls).toEqual([60, 60, 60, 60, 120].map((rate) => [undefined, 0, rate]));
  });

  it('shows a generated track directly once its producer states the rate', () => {
    const canvas = document.createElement('canvas');
    const { video, track } = capture();
    Object.assign(track, { writable: {} });
    const display = vi.fn();
    const stop = subscribeToCanvasFrames(canvas, display);
    publishCanvasFrame(canvas, video, 30);
    setTrackFrameRate(track as unknown as MediaStreamTrack, 60000 / 1001);
    publishCanvasFrame(canvas, video, 30);
    setTrackFrameRate(track as unknown as MediaStreamTrack, 120);
    publishCanvasFrame(canvas, video, 30);
    expect(display.mock.calls.map(([direct]) => direct)).toEqual([undefined, track, undefined]);
    stop();
  });
});

describe('composition scheduling', () => {
  it.each([30, 60])('limits presentation to %i fps without slowing preview paints', (rate) => {
    let refresh: FrameRequestCallback;
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { refresh = fn; return 1; });
    const paint = vi.fn();
    const stop = startCompositionClock(document.createElement('canvas'), rate, undefined, false, paint);
    for (let i = 0; i < 120; ++i) refresh!(i * 1000 / 120);
    expect(paint).toHaveBeenCalledTimes(120);
    expect(paint.mock.calls.filter(([slots]) => slots === 0)).toHaveLength(rate);
    refresh!(1500);
    expect(paint).toHaveBeenLastCalledWith(rate / 2, undefined);
    stop();
  });

  it('drives a 120 fps output on a 60 Hz host only during demand and leaves no callbacks', () => {
    vi.useFakeTimers();
    const canvas = document.createElement('canvas');
    const paint = vi.fn();
    const stop = startCompositionClock(canvas, 120, undefined, false, paint);
    vi.advanceTimersByTime(1000);
    expect(paint.mock.calls.length).toBeLessThan(65);
    paint.mockClear();
    const unsubscribe = subscribeToCanvasFrames(canvas, vi.fn());
    vi.advanceTimersByTime(1000);
    expect(paint.mock.calls.length).toBeGreaterThanOrEqual(118);
    expect(paint.mock.calls.length).toBeLessThanOrEqual(121);
    unsubscribe();
    paint.mockClear();
    vi.advanceTimersByTime(1000);
    expect(paint.mock.calls.length).toBeLessThan(65);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('renders 60 fps for a sender on a slower workbench without depending on its refresh', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 40));
    const paint = vi.fn();
    const stop = startCompositionClock(document.createElement('canvas'), 60, undefined, true, paint);
    vi.advanceTimersByTime(1040);
    expect(paint.mock.calls.length).toBeGreaterThanOrEqual(60);
    expect(paint.mock.calls.length).toBeLessThanOrEqual(61);
    stop();
  });

  it('preserves thumbnail throttling at high output rates', () => {
    vi.useFakeTimers();
    const paint = vi.fn();
    const stop = startCompositionClock(document.createElement('canvas'), 120, 10, true, paint);
    vi.advanceTimersByTime(1000);
    expect(paint).toHaveBeenCalledTimes(10);
    stop();
  });

  it('spreads thumbnails that start together across refreshes at an unchanged rate', () => {
    vi.useFakeTimers();
    const paints = Array.from({ length: 6 }, () => [] as number[]);
    const stops = paints.map((times) => startCompositionClock(document.createElement('canvas'), 60, 10, false, () => { times.push(performance.now()); }));
    vi.advanceTimersByTime(2000);
    // Everything has a picture at once; after that no two draw in the same refresh.
    expect(new Set(paints.map(([first]) => first)).size).toBe(1);
    const later = paints.flatMap((times) => times.slice(1));
    expect(new Set(later).size).toBe(later.length);
    for (const times of paints) {
      expect(times.length).toBeGreaterThanOrEqual(19);
      expect(times.length).toBeLessThanOrEqual(21);
    }
    stops.forEach((stop) => stop());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rests a parked Program only while no output reads it', () => {
    vi.useFakeTimers();
    const parking = document.createElement('div');
    parking.className = 'program-offscreen';
    const canvas = parking.appendChild(document.createElement('canvas'));
    const paint = vi.fn();
    const count = () => { paint.mockClear(); vi.advanceTimersByTime(1000); return paint.mock.calls.length; };
    const stop = startCompositionClock(canvas, 60, undefined, false, paint);
    expect(count()).toBeLessThanOrEqual(11);
    paint.mockClear();
    const unsubscribe = subscribeToCanvasFrames(canvas, vi.fn());
    vi.advanceTimersByTime(1000);
    expect(paint.mock.calls.length).toBeGreaterThanOrEqual(58);
    // Resting is not dropping: the first output frame reports nothing missed.
    expect(paint.mock.calls[0]![0] ?? 0).toBeLessThanOrEqual(1);
    unsubscribe();
    expect(count()).toBeLessThanOrEqual(12);
    document.createElement('div').appendChild(canvas);
    expect(count()).toBeGreaterThanOrEqual(58);
    stop();
    const stopSending = startCompositionClock(parking.appendChild(canvas), 60, undefined, true, paint);
    expect(count()).toBeGreaterThanOrEqual(58);
    stopSending();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not repaint a stale frame in a burst when a timer wakes just before the next deadline', () => {
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const paint = vi.fn();
    const stop = startCompositionClock(document.createElement('canvas'), 60, undefined, true, paint);
    vi.advanceTimersToNextFrame();
    // The 16.7 ms timer ran almost one frame late while the main thread was busy.
    now = 32;
    vi.advanceTimersByTime(17);
    expect(paint).toHaveBeenCalledTimes(2);
    now = 35;
    vi.advanceTimersByTime(3);
    expect(paint).toHaveBeenCalledTimes(2);
    // Even without any fresh source frames, a transition must continue.
    now = 38;
    vi.advanceTimersByTime(3);
    expect(paint).toHaveBeenCalledTimes(3);
    expect(paint.mock.calls[2][0]).toBe(0);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('live frames', () => {
  function installProcessor() {
    const streams: ReadableStreamDefaultController<VideoFrame>[] = [];
    const cancel = vi.fn();
    vi.stubGlobal('MediaStreamTrackProcessor', class {
      readonly readable = new ReadableStream<VideoFrame>({ start: (c) => { streams.push(c); }, cancel });
    });
    return { streams, cancel };
  }
  function frame(width = 1920) {
    return { displayWidth: width, displayHeight: 1080, close: vi.fn() } as unknown as VideoFrame;
  }
  it('lets a fresh live picture win over a second timer paint after a renderer stall', async () => {
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { streams } = installProcessor();
    const { video } = capture();
    const pictures: unknown[] = [];
    const stop = startCompositionClock(document.createElement('canvas'), 60, undefined, true,
      (_, live) => { pictures.push(live?.get(video)); });
    vi.advanceTimersToNextFrame();
    const first = frame();
    now = 17;
    streams[0].enqueue(first);
    await Promise.resolve();
    now = 49;
    vi.advanceTimersByTime(25);
    expect(pictures).toHaveLength(3);
    expect(pictures.at(-1)).toBe(first);
    now = 56;
    vi.advanceTimersByTime(7);
    const fresh = frame();
    now = 57;
    streams[0].enqueue(fresh);
    await Promise.resolve();
    expect(pictures).toHaveLength(4);
    expect(pictures.at(-1)).toBe(fresh);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('paints a half-rate input as it arrives and fills the frame between', async () => {
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const { streams } = installProcessor();
    const { video, track } = capture();
    track.getSettings = () => ({ frameRate: 30 });
    const paints: number[] = [];
    const stop = startCompositionClock(document.createElement('canvas'), 60, undefined, true, (_, live) => { live?.get(video); paints.push(now); });
    const step = async (until: number) => { while (now < until) { now += 1; vi.advanceTimersByTime(1); await Promise.resolve(); } };
    await step(40);
    for (let arrival = 50; arrival <= 183; arrival += 33) {
      await step(arrival);
      streams[0].enqueue(frame());
      await Promise.resolve();
    }
    await step(200);
    stop();
    const following = paints.filter((at) => at >= 83);
    for (const arrival of [83, 116, 149, 182]) expect(following).toContain(arrival);
    const gaps = following.slice(1).map((at, index) => at - following[index]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(14);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(19);
  });

  it('shares a single latest sample across nested scenes and never stops the input', async () => {
    const { streams, cancel } = installProcessor();
    const { video, track } = capture();
    const ready = vi.fn();
    const live = new LiveFrames(ready, 60);
    expect(live.get(video)).toBe(video);
    live.finishPaint();
    const first = frame();
    streams[0].enqueue(first);
    await Promise.resolve();
    expect(live.get(video)).toBe(first);
    expect(live.get(video)).toBe(first);
    expect(streams).toHaveLength(1);
    live.finishPaint();
    const resized = frame(1280);
    streams[0].enqueue(resized);
    await Promise.resolve();
    expect(first.close).toHaveBeenCalledOnce();
    expect(live.get(video)).toBe(video);
    live.finishPaint();
    track.muted = true;
    expect(live.get(video)).toBe(video);
    live.finishPaint();
    expect(resized.close).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(ready).toHaveBeenCalledTimes(2);
    expect(track.stop).not.toHaveBeenCalled();
  });

  it('tracks observed frame timestamps when a device reports the wrong rate or changes rate in place', async () => {
    const { streams } = installProcessor();
    const { video } = capture();
    const ready = vi.fn();
    const live = new LiveFrames(ready, 120);
    live.get(video);
    let timestamp = 0;
    for (let i = 0; i < 15; i++) {
      streams[0].enqueue(Object.assign(frame(), { timestamp }));
      await Promise.resolve();
      timestamp += 1_000_000 / 120;
    }
    // Half the output's rate paces every second frame, and the timestamps then show the full rate.
    expect(ready.mock.calls.map(([span]) => span)).toEqual([...Array(12).fill(2), 1, 1, 1]);
    for (let i = 0; i < 24; i++) {
      streams[0].enqueue(Object.assign(frame(), { timestamp }));
      await Promise.resolve();
      timestamp += 1_000_000 / 50;
    }
    ready.mockClear();
    streams[0].enqueue(Object.assign(frame(), { timestamp }));
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
    live.finishPaint(true);
  });

  it('closes in-flight frames on disposal and falls back when processing is unavailable', async () => {
    const { streams } = installProcessor();
    const { video } = capture();
    const ready = vi.fn();
    const live = new LiveFrames(ready, 60);
    live.get(video);
    const pending = frame();
    streams[0].enqueue(pending);
    live.finishPaint(true);
    await Promise.resolve();
    expect(pending.close).toHaveBeenCalledOnce();
    expect(ready).not.toHaveBeenCalled();
    vi.stubGlobal('MediaStreamTrackProcessor', class { constructor() { throw new Error('Not supported'); } });
    expect(new LiveFrames(ready, 60).get(video)).toBe(video);
  });
});
