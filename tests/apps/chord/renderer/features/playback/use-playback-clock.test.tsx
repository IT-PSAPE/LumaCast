import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestProject, createTestStore, type TestChordStore } from '../../test-store';

let testStore: TestChordStore;

vi.mock('../../../../../../apps/chord/renderer/store', () => ({
  useChordStore: Object.assign(
    (selector: (state: TestChordStore) => unknown) => selector(testStore),
    { getState: () => testStore },
  ),
}));

import { usePlaybackClock } from '../../../../../../apps/chord/renderer/features/playback/use-playback-clock';

interface FakeAudio extends EventTarget {
  currentTime: number;
  readyState: number;
  error: unknown;
  getAttribute: () => string | null;
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
}

function fakeAudio(overrides: Partial<FakeAudio> = {}): FakeAudio {
  return Object.assign(new EventTarget(), {
    currentTime: 0,
    readyState: 4,
    error: null,
    getAttribute: () => 'lumachord://file/a.mp3',
    play: vi.fn(async () => {}),
    pause: vi.fn(),
    ...overrides,
  }) as FakeAudio;
}

function Harness({ audio }: { audio: FakeAudio | null }) {
  usePlaybackClock(audio as unknown as HTMLAudioElement | null);
  return null;
}

function makeStore(overrides: Partial<TestChordStore> = {}): TestChordStore {
  const store: TestChordStore = createTestStore({
    document: { project: createTestProject({ audio: null }), path: null },
    playback: { playing: true, timeMs: 0, loop: false },
    ...overrides,
  });
  store.tick = vi.fn((timeMs: number) => {
    store.playback = { ...store.playback, timeMs };
  });
  store.pause = vi.fn(() => {
    store.playback = { ...store.playback, playing: false };
  });
  return store;
}

const frame = 16;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('usePlaybackClock', () => {
  it('advances on the wall clock when no audio is loaded, even though an <audio> element exists', () => {
    testStore = makeStore();
    const audio = fakeAudio({ readyState: 0 });
    render(<Harness audio={audio} />);
    act(() => void vi.advanceTimersByTime(frame * 10));
    expect(testStore.playback.timeMs).toBeGreaterThan(100);
    expect(audio.play).not.toHaveBeenCalled();
  });

  it('falls back to the wall clock when the audio file is missing (load error)', () => {
    testStore = makeStore({
      media: { audioUrl: 'lumachord://file/gone.mp3', backgroundUrl: null },
      document: { project: createTestProject({ audio: { path: '/gone.mp3', name: 'gone.mp3', durationMs: 60_000 } }), path: null },
    });
    const audio = fakeAudio({ readyState: 0, error: { code: 4 } });
    render(<Harness audio={audio} />);
    act(() => void vi.advanceTimersByTime(frame * 10));
    expect(testStore.playback.timeMs).toBeGreaterThan(100);
    expect(audio.currentTime).toBe(0);
  });

  it('follows audio.currentTime when audio is present and playable', () => {
    testStore = makeStore({
      media: { audioUrl: 'lumachord://file/a.mp3', backgroundUrl: null },
      document: { project: createTestProject({ audio: { path: '/a.mp3', name: 'a.mp3', durationMs: 60_000 } }), path: null },
    });
    const audio = fakeAudio({ currentTime: 12.5 });
    render(<Harness audio={audio} />);
    expect(audio.play).toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(frame * 2));
    expect(testStore.playback.timeMs).toBe(12_500);
  });

  it('switches to the audio clock once the source finishes loading', () => {
    testStore = makeStore({
      media: { audioUrl: 'lumachord://file/a.mp3', backgroundUrl: null },
      document: { project: createTestProject({ audio: { path: '/a.mp3', name: 'a.mp3', durationMs: 60_000 } }), path: null },
    });
    const audio = fakeAudio({ readyState: 0, currentTime: 30 });
    render(<Harness audio={audio} />);
    act(() => void vi.advanceTimersByTime(frame * 3));
    expect(testStore.playback.timeMs).toBeLessThan(1000);
    audio.readyState = 4;
    act(() => {
      audio.dispatchEvent(new Event('loadedmetadata'));
    });
    act(() => void vi.advanceTimersByTime(frame * 2));
    expect(testStore.playback.timeMs).toBe(30_000);
  });

  it('resyncs the wall clock on an external seek', () => {
    testStore = makeStore();
    const { rerender } = render(<Harness audio={null} />);
    act(() => void vi.advanceTimersByTime(frame * 3));
    testStore.playback = { ...testStore.playback, timeMs: 5000 };
    rerender(<Harness audio={null} />);
    act(() => void vi.advanceTimersByTime(frame * 5));
    expect(testStore.playback.timeMs).toBeGreaterThanOrEqual(5000);
    expect(testStore.playback.timeMs).toBeLessThan(5400);
  });

  it('seeks the audio element when the playhead is moved externally', () => {
    testStore = makeStore({
      media: { audioUrl: 'lumachord://file/a.mp3', backgroundUrl: null },
      document: { project: createTestProject({ audio: { path: '/a.mp3', name: 'a.mp3', durationMs: 60_000 } }), path: null },
      playback: { playing: false, timeMs: 0, loop: false },
    });
    const audio = fakeAudio();
    const { rerender } = render(<Harness audio={audio} />);
    testStore.playback = { ...testStore.playback, timeMs: 20_000 };
    rerender(<Harness audio={audio} />);
    expect(audio.currentTime).toBe(20);
  });

  it('stops at the end and pauses when not looping', () => {
    testStore = makeStore({ playback: { playing: true, timeMs: 9900, loop: false } });
    render(<Harness audio={null} />);
    act(() => void vi.advanceTimersByTime(frame * 20));
    expect(testStore.tick).toHaveBeenLastCalledWith(10_000);
    expect(testStore.pause).toHaveBeenCalled();
  });

  it('wraps to zero and keeps playing when looping', () => {
    testStore = makeStore({ playback: { playing: true, timeMs: 9900, loop: true } });
    render(<Harness audio={null} />);
    act(() => void vi.advanceTimersByTime(frame * 20));
    expect(testStore.tick).toHaveBeenCalledWith(0);
    expect(testStore.pause).not.toHaveBeenCalled();
    expect(testStore.playback.timeMs).toBeLessThan(500);
  });
});
