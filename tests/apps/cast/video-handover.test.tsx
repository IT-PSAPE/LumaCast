// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MediaAsset } from '@lumacast/composition';
import { useVideoPlayback } from '../../../apps/cast/renderer/contexts/playback/use-video-playback';

// The video pool is the real one: what is tested is how the two work together.
const bus = vi.hoisted(() => new Set<HTMLMediaElement>());
vi.mock('../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({
  addNdiAudioElement: (element: HTMLMediaElement) => { bus.add(element); },
  removeNdiAudioElement: (element: HTMLMediaElement) => { bus.delete(element); },
}));

// The pool keeps players for later, so each test has files of its own.
let folder = 0;
const library = () => ['a', 'b'].map((id, order) => ({
  id, type: 'video', name: id.toUpperCase(), src: `/${folder}/${id}.mp4`, width: null, height: null, duration: null, codec: null, order, createdAt: '', updatedAt: '',
})) as MediaAsset[];

let paused: WeakMap<HTMLMediaElement, boolean>;
let videos: HTMLVideoElement[];
const player = (id: string) => videos.filter((video) => video.src.endsWith(`/${folder}/${id}.mp4`)).at(-1)!;
const isPlaying = (id: string) => !player(id).paused;
const isHeard = (id: string) => bus.has(player(id));

beforeEach(() => {
  vi.useFakeTimers();
  bus.clear();
  folder += 1;
  paused = new WeakMap();
  videos = [];
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((name: string, options?: ElementCreationOptions) => {
    const element = create(name, options);
    if (name === 'video') videos.push(element as HTMLVideoElement);
    return element;
  }) as typeof document.createElement);
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) { return paused.get(this) ?? true; });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    paused.set(this, false);
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (paused.get(this) ?? true) return;
    paused.set(this, true);
    this.dispatchEvent(new Event('pause'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function loads(id: string) { act(() => { player(id).dispatchEvent(new Event('loadeddata')); }); await wait(0); }
/** The clock of a video moves, so it can be heard. */
async function starts(id: string) { player(id).currentTime = 0.1; await wait(40); }

function setup() {
  const assets = library();
  const { result } = renderHook(() => {
    const [id, setId] = useState<string | null>(null);
    return useVideoPlayback({
      mediaAssets: assets, videoLayerAsset: assets.find((asset) => asset.id === id) ?? null, videoLayerAssetId: id, setVideoLayerAssetId: setId, setStatusText: vi.fn(),
    });
  });
  const video = () => result.current.video;
  return { video, arm: async (id: string) => { act(() => video().armVideo(id)); await wait(0); } };
}

it('is heard until the next one starts, and then no more', async () => {
  const { arm } = setup();
  await arm('a'); await loads('a'); await starts('a');
  await arm('b');
  await wait(1_000);
  expect([isPlaying('a'), isHeard('a')]).toEqual([true, true]);
  await loads('b');
  expect([isHeard('a'), isHeard('b')]).toEqual([true, true]);
  await starts('b');
  expect([isPlaying('a'), isHeard('a'), isPlaying('b'), isHeard('b')]).toEqual([false, false, true, true]);
});

it('is still heard when it is chosen again before the other one could start', async () => {
  const { arm } = setup();
  await arm('a'); await loads('a'); await starts('a');
  await arm('b');
  await arm('a');
  await wait(1_000);
  await starts('a');
  expect([isPlaying('a'), isHeard('a')]).toEqual([true, true]);
  expect(bus.size).toBe(1);
});

it('does not start one again that was paused or had ended', async () => {
  const { arm, video } = setup();
  await arm('a'); await loads('a'); await starts('a');
  act(() => video().pause());
  await arm('b');
  await wait(1_000);
  expect(isPlaying('a')).toBe(false);
  await loads('b'); await starts('b');
  expect([isPlaying('a'), isPlaying('b'), isHeard('a')]).toEqual([false, true, false]);
});

it('plays on when it is chosen again after a pause and its volume changes', async () => {
  const { arm, video } = setup();
  await arm('a'); await loads('a'); await starts('a');
  act(() => video().pause());
  await arm('b');
  player('a').currentTime = 0;
  await arm('a');
  act(() => video().setVolume(0.5));
  await wait(0);
  expect(isPlaying('a')).toBe(true);
  expect(player('a').volume).toBe(0.5);
});

it('stops at once when the layer is cleared, or paused while the next one loads', async () => {
  const { arm, video } = setup();
  await arm('a'); await loads('a'); await starts('a');
  await arm('b');
  act(() => video().pause());
  expect(isPlaying('a')).toBe(false);
  act(() => video().play());
  act(() => video().clearVideo());
  await wait(0);
  expect(isPlaying('a')).toBe(false);
  expect(bus.size).toBe(0);
});

it('does not run on for good when the next one never loads', async () => {
  const { arm } = setup();
  await arm('a'); await loads('a'); await starts('a');
  await arm('b');
  await wait(4_900);
  expect(isPlaying('a')).toBe(true);
  await wait(200);
  expect([isPlaying('a'), isHeard('a')]).toEqual([false, false]);
});
