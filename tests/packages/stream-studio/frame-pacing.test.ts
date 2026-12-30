// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startCompositionClock } from '../../../packages/stream-studio/src/canvas/composition-clock';

/** Frames count from 0, so that what was shown tells what was lost, repeated or out of order. */
interface Numbered { index: number }

let now = 0;
let deliver: (frame: VideoFrame) => void;
beforeEach(() => {
  now = 0;
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('MediaStreamTrackProcessor', class {
    readonly readable = new ReadableStream<VideoFrame>({ start: (controller) => { deliver = (frame) => controller.enqueue(frame); } });
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The same few irregular numbers each time. */
function noise(seed: number) {
  let state = seed;
  return () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
}

interface Run { inputRate: number; outputRate: number; seconds?: number; arrival: (index: number) => number; busy?: (at: number) => number }

/** Plays numbered frames that arrive at the given times into a composition, and says what it painted. */
async function play({ inputRate, outputRate, seconds = 20, arrival, busy = () => 0 }: Run) {
  const open = new Set<number>();
  const track = { readyState: 'live', enabled: true, muted: false, getSettings: () => ({ frameRate: inputRate }) };
  const video = { paused: false, videoWidth: 1920, videoHeight: 1080, srcObject: { getVideoTracks: () => [track] } } as unknown as HTMLVideoElement;
  const shown: number[] = [];
  let blockedUntil = 0;
  const stop = startCompositionClock(document.createElement('canvas'), outputRate, undefined, true, (_missed, live) => {
    const picture = live?.get(video) as unknown as Numbered | undefined;
    if (picture?.index !== undefined && now > 2000) shown.push(picture.index);
    blockedUntil = now + busy(now);
  });
  let next = 0;
  let most = 0;
  for (; now < seconds * 1000; now += 1) {
    while (arrival(next) <= now) {
      const index = next;
      open.add(index);
      deliver({ index, timestamp: Math.round(arrival(next) * 1000), displayWidth: 1920, displayHeight: 1080, close: () => { open.delete(index); } } as unknown as VideoFrame);
      next += 1;
    }
    most = Math.max(most, open.size);
    if (now < blockedUntil) continue;
    await vi.advanceTimersByTimeAsync(1);
  }
  stop();
  await vi.advanceTimersByTimeAsync(0);
  let repeated = 0, lost = 0, backwards = 0;
  for (let at = 1; at < shown.length; at += 1) {
    const step = shown[at]! - shown[at - 1]!;
    if (step === 0) repeated += 1; else if (step < 0) backwards += 1; else lost += step - 1;
  }
  return { painted: shown.length, repeated, lost, backwards, most, left: open.size, steps: shown.slice(1).map((index, at) => index - shown[at]!) };
}

/** A page paints only on a refresh of the display, so a 30 fps video comes 16, 33 or 50 ms apart. */
const onRefresh = (rate: number, seed = 7) => {
  const random = noise(seed);
  const late: number[] = [];
  return (index: number) => {
    while (late.length <= index) late.push(random() * 14);
    return Math.ceil((index * 1000 / rate + 5 + late[index]!) / (1000 / 60)) * (1000 / 60);
  };
};

it.each([[30, 30], [60, 60], [30, 60], [25, 30], [24, 30], [50, 60]])('shows every frame of a %i fps video at %i fps, in order', async (inputRate, outputRate) => {
  const { painted, repeated, lost, backwards, left } = await play({ inputRate, outputRate, arrival: onRefresh(inputRate) });
  expect({ lost, backwards, left }).toEqual({ lost: 0, backwards: 0, left: 0 });
  // Only the slots that a slower video cannot fill.
  expect(Math.abs(repeated - painted * (1 - inputRate / outputRate))).toBeLessThan(6);
});

it('takes every second frame of a video twice as fast', async () => {
  const { steps, most } = await play({ inputRate: 60, outputRate: 30, seconds: 60, arrival: onRefresh(60) });
  expect(steps.filter((step) => step !== 2)).toEqual([]);
  expect(most).toBeLessThan(7);
});

it('stays in step through hiccups of the input', async () => {
  const even = onRefresh(30);
  // Every second, three frames never come.
  const kept = Array.from({ length: 1000 }, (_, index) => index).filter((index) => index % 30 > 2 || index < 30);
  const { lost, repeated, backwards } = await play({ inputRate: 30, outputRate: 30, arrival: (index) => (index < kept.length ? even(kept[index]!) : Infinity) });
  // Eighteen times three slots have nothing new. No frame that came is lost for it, but for a few.
  expect(backwards).toBe(0);
  expect(lost).toBeLessThan(6);
  expect(repeated).toBeLessThan(18 * 3 + 6);
});

it('follows an input that changes its rate', async () => {
  // 60 fps for ten seconds, then 30.
  const even = onRefresh(60);
  const { steps, backwards } = await play({ inputRate: 60, outputRate: 30, arrival: (index) => even(index < 600 ? index : 600 + (index - 600) * 2) });
  expect(backwards).toBe(0);
  expect(steps.slice(-150).filter((step) => step !== 1)).toEqual([]);
});

it('comes through busy moments with a few frames lost, no delay that builds up and nothing out of order', async () => {
  // A tenth of a second once every two seconds.
  const { repeated, lost, backwards, most } = await play({ inputRate: 30, outputRate: 30, arrival: onRefresh(30), busy: (at) => (at % 2000 < 34 ? 100 : 0) });
  expect(backwards).toBe(0);
  expect(lost).toBeLessThan(30);
  expect(repeated).toBeLessThan(30);
  expect(most).toBeLessThan(9);
});

it('shows the newest picture of a source that comes when it likes', async () => {
  // A shared screen sends a picture when something on it changes.
  const random = noise(3);
  const times = [100];
  while (times.at(-1)! < 25_000) times.push(times.at(-1)! + 15 + random() * 400);
  const { backwards, most } = await play({ inputRate: 0, outputRate: 30, arrival: (index) => times[index] ?? Infinity });
  expect(backwards).toBe(0);
  expect(most).toBeLessThan(3);
});
