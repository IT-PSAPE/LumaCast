import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSoundPlayer } from "../../../../apps/soundboard/renderer/use-sound-player";
import type { AudioPort } from "../../../../apps/soundboard/renderer/sound-ports";
import type { Sound, SoundPlaybackSettings } from "../../../../apps/soundboard/shared/desktop-api";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const sound = (id = "a"): Sound => ({ id, name: id, fileName: `${id}.managed` });
const defaults: SoundPlaybackSettings = { startTime: 0, endTime: null, loop: false, shortcut: null };

class FakeAudio implements AudioPort {
  currentTime = 0;
  duration = Number.NaN;
  paused = true;
  loop = false;
  src = "audio";
  listeners = new Map<string, Set<EventListener>>();
  load = vi.fn();
  play = vi.fn(async () => { this.paused = false; this.dispatch("play"); });
  pause = vi.fn(() => { this.paused = true; this.dispatch("pause"); });
  addEventListener = ((type: string, listener: EventListener) => { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(listener); }) as AudioPort["addEventListener"];
  removeEventListener = ((type: string, listener: EventListener) => { this.listeners.get(type)?.delete(listener); }) as AudioPort["removeEventListener"];
  dispatch(type: string) { for (const listener of [...(this.listeners.get(type) ?? [])]) listener(new Event(type)); }
  loadMetadata(duration: number) { this.duration = duration; this.dispatch("loadedmetadata"); }
  listenerCount() { return [...this.listeners.values()].reduce((n, set) => n + set.size, 0); }
}

type Probe = { sound: Sound; signal: AbortSignal; resolve: (duration: number) => void; reject: (reason: Error) => void };

function setup(options: { settings?: SoundPlaybackSettings; busy?: boolean } = {}) {
  const elements: FakeAudio[] = [];
  const probes: Probe[] = [];
  const probeDuration = vi.fn((probed: Sound, signal: AbortSignal) => new Promise<number>((resolve, reject) => { probes.push({ sound: probed, signal, resolve, reject }); }));
  const audioFactory = vi.fn((_: Sound) => { const element = new FakeAudio(); elements.push(element); return element; });
  const hook = renderHook(
    ({ settings, id }: { settings: SoundPlaybackSettings; id: string }) =>
      useSoundPlayer({ sound: sound(id), settings, busy: options.busy ?? false, audioFactory, probeDuration }),
    { initialProps: { settings: options.settings ?? defaults, id: "a" } },
  );
  return { ...hook, elements, audioFactory, probes, probeDuration };
}

describe("useSoundPlayer lazy element lifetime", () => {
  it("creates no playback element until it is prepared or played, but probes the duration on mount", () => {
    const { audioFactory, probeDuration, result } = setup();
    expect(audioFactory).not.toHaveBeenCalled();
    expect(probeDuration).toHaveBeenCalledTimes(1);
    expect(result.current.canPlay).toBe(false);
    expect(result.current.duration).toBe(0);
  });

  it("shows the duration and enables playback from the probe alone, with no hover or focus", async () => {
    const { audioFactory, probes, result } = setup();
    await act(async () => probes[0]!.resolve(42));
    expect(result.current.duration).toBe(42);
    expect(result.current.canPlay).toBe(true);
    expect(audioFactory).not.toHaveBeenCalled();
  });

  it("starts the playback element at the saved range start when the probe reports the duration", async () => {
    const { probes, result } = setup({ settings: { ...defaults, startTime: 3, endTime: 6 } });
    await act(async () => probes[0]!.resolve(10));
    expect(result.current.current).toBe(3);
    expect(result.current.error).toBe("");
  });

  it("reports a saved range outside the probed duration", async () => {
    const { probes, result, rerender } = setup({ settings: { ...defaults, startTime: 20 } });
    await act(async () => probes[0]!.resolve(10));
    expect(result.current.error).toBe("The saved time range is outside this audio file.");
    expect(result.current.canPlay).toBe(false);
    rerender({ settings: { ...defaults, startTime: 2 }, id: "a" });
    expect(result.current.error).toBe("");
    expect(result.current.canPlay).toBe(true);
  });

  it("reports an unreadable file when the probe fails", async () => {
    const { probes, result } = setup();
    await act(async () => probes[0]!.reject(new Error("nope")));
    expect(result.current.error).toBe("This audio file couldn’t be loaded.");
    expect(result.current.canPlay).toBe(false);
  });

  it("aborts the probe on unmount and ignores a late result", async () => {
    const { probes, result, unmount } = setup();
    unmount();
    expect(probes[0]!.signal.aborted).toBe(true);
    await act(async () => probes[0]!.resolve(5));
    expect(result.current.duration).toBe(0);
  });

  it("probes again when the sound id changes", () => {
    const { probeDuration, probes, rerender } = setup();
    rerender({ settings: defaults, id: "b" });
    expect(probeDuration).toHaveBeenCalledTimes(2);
    expect(probes[0]!.signal.aborted).toBe(true);
    expect(probes[1]!.sound.id).toBe("b");
  });

  it("prepare creates exactly one element and exposes its duration", () => {
    const { audioFactory, elements, result } = setup();
    act(() => result.current.prepare());
    act(() => result.current.prepare());
    expect(audioFactory).toHaveBeenCalledTimes(1);
    act(() => elements[0]!.loadMetadata(12));
    expect(result.current.duration).toBe(12);
    expect(result.current.canPlay).toBe(true);
  });

  it("blocks warm-up while suspended and releases synchronously after confirmation", async () => {
    const { audioFactory, elements, probes, result } = setup();
    act(() => result.current.prepare());
    elements[0]!.src = "lumasoundboard://audio/a";
    await act(async () => probes[0]!.resolve(10));
    elements[0]!.currentTime = 4;
    act(() => { void result.current.toggle(); });
    expect(elements[0]!.paused).toBe(false);

    let suspension!: ReturnType<typeof result.current.suspendForRemoval>;
    act(() => { suspension = result.current.suspendForRemoval(); });
    act(() => result.current.prepare());
    expect(audioFactory).toHaveBeenCalledTimes(1);
    expect(elements[0]!.src).toBe("lumasoundboard://audio/a");
    expect(elements[0]!.paused).toBe(false);
    expect(elements[0]!.currentTime).toBe(4);
    expect(elements[0]!.pause).not.toHaveBeenCalled();

    act(() => suspension.release());
    expect(elements[0]!.paused).toBe(true);
    expect(elements[0]!.currentTime).toBe(4);
    expect(elements[0]!.src).toBe("");
    expect(elements[0]!.load).toHaveBeenCalledOnce();
    expect(elements[0]!.listenerCount()).toBe(0);

    act(() => suspension.restore());
    expect(audioFactory).toHaveBeenCalledTimes(2);
    expect(elements[1]!.src).toBe("audio");
  });

  it("a first toggle creates the element and starts playing once metadata arrives", async () => {
    const { elements, result } = setup();
    act(() => result.current.toggle());
    expect(elements).toHaveLength(1);
    expect(elements[0]!.play).not.toHaveBeenCalled();
    await act(async () => elements[0]!.loadMetadata(10));
    expect(elements[0]!.play).toHaveBeenCalledTimes(1);
    expect(result.current.playing).toBe(true);
  });

  it("does not start a deferred play if loading fails", async () => {
    const { elements, result } = setup();
    act(() => result.current.toggle());
    act(() => elements[0]!.dispatch("error"));
    await act(async () => elements[0]!.loadMetadata(10));
    expect(elements[0]!.play).not.toHaveBeenCalled();
    expect(result.current.playing).toBe(false);
  });

  it("disposes the element, listeners and timers on unmount", async () => {
    vi.useFakeTimers();
    const { elements, result, unmount } = setup({ settings: { ...defaults, endTime: 5 } });
    act(() => result.current.prepare());
    act(() => elements[0]!.loadMetadata(10));
    await act(async () => result.current.toggle());
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(elements[0]!.pause).toHaveBeenCalled();
    expect(elements[0]!.src).toBe("");
    expect(elements[0]!.load).toHaveBeenCalled();
    expect(elements[0]!.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("unmounting before activation touches nothing", () => {
    const { audioFactory, unmount } = setup();
    unmount();
    expect(audioFactory).not.toHaveBeenCalled();
  });

  it("replaces the element when the sound id changes, disposing the old one", () => {
    const { elements, result, rerender } = setup();
    act(() => result.current.prepare());
    rerender({ settings: defaults, id: "b" });
    expect(elements).toHaveLength(2);
    expect(elements[0]!.src).toBe("");
    expect(elements[0]!.listenerCount()).toBe(0);
  });
});

describe("useSoundPlayer playback", () => {
  async function ready(settings = defaults, duration = 10) {
    const context = setup({ settings });
    act(() => context.result.current.prepare());
    await act(async () => context.elements[0]!.loadMetadata(duration));
    return context;
  }

  it("toggles play and pause", async () => {
    const { elements, result } = await ready();
    await act(async () => result.current.toggle());
    expect(result.current.playing).toBe(true);
    await act(async () => result.current.toggle());
    expect(elements[0]!.pause).toHaveBeenCalled();
    expect(result.current.playing).toBe(false);
  });

  it("starts at the range start and stops at the range end", async () => {
    vi.useFakeTimers();
    const { elements, result } = await ready({ ...defaults, startTime: 2, endTime: 4 });
    expect(elements[0]!.currentTime).toBe(2);
    await act(async () => result.current.toggle());
    elements[0]!.currentTime = 4;
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(elements[0]!.paused).toBe(true);
    expect(elements[0]!.currentTime).toBe(2);
    expect(result.current.playing).toBe(false);
  });

  it("loops a trimmed range by seeking back to its start", async () => {
    vi.useFakeTimers();
    const { elements, result } = await ready({ ...defaults, startTime: 1, endTime: 3, loop: true });
    await act(async () => result.current.toggle());
    elements[0]!.currentTime = 3;
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(elements[0]!.currentTime).toBe(1);
    expect(elements[0]!.play).toHaveBeenCalledTimes(2);
  });

  it("uses native looping only for the whole file", async () => {
    const whole = await ready({ ...defaults, loop: true });
    expect(whole.elements[0]!.loop).toBe(true);
    cleanup();
    const trimmed = await ready({ ...defaults, loop: true, startTime: 1 });
    expect(trimmed.elements[0]!.loop).toBe(false);
  });

  it("refuses to play a range outside the file and reports it", async () => {
    const { elements, result } = await ready({ ...defaults, startTime: 20 });
    expect(result.current.error).toBe("The saved time range is outside this audio file.");
    expect(result.current.canPlay).toBe(false);
    await act(async () => result.current.toggle());
    expect(elements[0]!.play).not.toHaveBeenCalled();
  });

  it("ignores play while busy", async () => {
    const context = setup({ busy: true });
    act(() => context.result.current.prepare());
    await act(async () => context.elements[0]!.loadMetadata(10));
    await act(async () => context.result.current.toggle());
    expect(context.elements[0]!.play).not.toHaveBeenCalled();
  });

  it("reports a blocked play and does not claim to be playing", async () => {
    const { elements, result } = await ready();
    elements[0]!.play.mockRejectedValueOnce(Object.assign(new Error("blocked"), { name: "NotAllowedError" }));
    await act(async () => result.current.toggle());
    expect(result.current.playing).toBe(false);
    expect(result.current.error).toBe("Playback was blocked. Try again.");
  });

  it("ignores a play promise that resolves after unmount", async () => {
    const { elements, result, unmount } = await ready();
    let resolvePlay!: () => void;
    elements[0]!.play.mockImplementationOnce(() => new Promise<void>((resolve) => { resolvePlay = resolve; }));
    act(() => { void result.current.toggle(); });
    unmount();
    await act(async () => resolvePlay());
    expect(elements[0]!.listenerCount()).toBe(0);
  });

  it("stop returns to the range start", async () => {
    const { elements, result } = await ready({ ...defaults, startTime: 1.5 });
    await act(async () => result.current.toggle());
    elements[0]!.currentTime = 6;
    act(() => result.current.stop());
    expect(elements[0]!.paused).toBe(true);
    expect(elements[0]!.currentTime).toBe(1.5);
    expect(result.current.current).toBe(1.5);
  });

  it("seek clamps into the range", async () => {
    const { elements, result } = await ready({ ...defaults, startTime: 2, endTime: 6 });
    act(() => result.current.seek(100));
    expect(elements[0]!.currentTime).toBe(6);
    act(() => result.current.seek(-5));
    expect(elements[0]!.currentTime).toBe(2);
  });

  it("applies a range change without recreating the element", async () => {
    const { elements, result, rerender } = await ready();
    rerender({ settings: { ...defaults, startTime: 3 }, id: "a" });
    expect(elements).toHaveLength(1);
    expect(elements[0]!.currentTime).toBe(3);
    expect(result.current.canPlay).toBe(true);
  });
});
