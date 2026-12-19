// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sampleWaveform, useAudioWaveform } from '../../../apps/cast/renderer/features/playback/use-audio-waveform';
import { getFilmstripFrameSize, getFilmstripSampleTimes } from '../../../apps/cast/renderer/features/playback/use-video-filmstrip';
import { formatPlaybackTime } from '../../../apps/cast/renderer/features/playback/format-playback-time';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('playback media analysis', () => {
  it('samples all channels, normalizes peaks, and tolerates empty and invalid samples', () => {
    expect(sampleWaveform([])).toEqual([]);
    expect(sampleWaveform([new Float32Array([1])], 0)).toEqual([]);
    expect(sampleWaveform([new Float32Array([0, -0.25, 0.5, 0]), new Float32Array([0.5, 0, 0, -1])], 2)).toEqual([0.5, 1]);
    expect(sampleWaveform([new Float32Array([NaN, Infinity, 0])], 3)).toEqual([0, 0, 0]);
    expect(sampleWaveform([new Float32Array(6000).fill(0.25)], 2)).toEqual([1, 1]);
  });

  it('formats time and bounds filmstrip dimensions and sample positions', () => {
    expect([0, 9.9, 60, 3661, -1, NaN, Infinity].map(formatPlaybackTime)).toEqual(['0:00', '0:09', '1:00', '61:01', '0:00', '0:00', '0:00']);
    expect(getFilmstripFrameSize(1920, 1080)).toEqual({ width: 160, height: 90 });
    expect(getFilmstripFrameSize(100, 200)).toEqual({ width: 45, height: 90 });
    expect(getFilmstripFrameSize(10, 8)).toEqual({ width: 10, height: 8 });
    expect(getFilmstripFrameSize(0, 1)).toBeNull();
    expect(getFilmstripFrameSize(Infinity, 1)).toBeNull();
    expect(getFilmstripSampleTimes(0)).toEqual([]);
    expect(getFilmstripSampleTimes(NaN)).toEqual([]);
    expect(getFilmstripSampleTimes(10, 0)).toEqual([]);
    expect(getFilmstripSampleTimes(10, 1)).toEqual([5]);
    expect(getFilmstripSampleTimes(10, 3)).toEqual([0, 4.975, 9.95]);
    expect(getFilmstripSampleTimes(1).at(-1)).toBeCloseTo(0.99);
  });

  it('shares audio decoding across subscribers and remounts without opening the live audio device', async () => {
    const decoding = deferred<AudioBuffer>();
    const fetchAudio = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }));
    const decode = vi.fn(() => decoding.promise);
    const context = vi.fn(function () { return { decodeAudioData: decode }; });
    vi.stubGlobal('fetch', fetchAudio);
    vi.stubGlobal('OfflineAudioContext', context);

    const first = renderHook(() => useAudioWaveform('audio:shared'));
    const second = renderHook(() => useAudioWaveform('audio:shared'));
    await waitFor(() => expect(decode).toHaveBeenCalledTimes(1));
    expect(context).toHaveBeenCalledWith(1, 1, 44100);
    first.unmount();
    await act(async () => decoding.resolve({
      numberOfChannels: 2,
      getChannelData: (channel: number) => new Float32Array(channel ? [0, -1] : [0.5, 0]),
    } as AudioBuffer));
    expect(second.result.current).toMatchObject({ status: 'ready', peaks: [0.5, 1] });
    second.unmount();
    const remount = renderHook(() => useAudioWaveform('audio:shared'));
    expect(remount.result.current.status).toBe('ready');
    expect(fetchAudio).toHaveBeenCalledTimes(1);
  });

  it('retries failed audio fetch and decode, and ignores stale work after cache eviction', async () => {
    const held = deferred<ArrayBuffer>();
    let heldSignal: AbortSignal | undefined;
    let attempts = 0;
    const fetchAudio = vi.fn(async (src: string, options: { signal: AbortSignal }) => {
      if (src === 'audio:held') {
        heldSignal = options.signal;
        return { ok: true, arrayBuffer: () => held.promise };
      }
      if (src === 'audio:retry' && ++attempts === 1) return { ok: false };
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(1) };
    });
    let failDecode = true;
    const decode = vi.fn(async () => {
      if (failDecode) { failDecode = false; throw new Error('decode failed'); }
      return { numberOfChannels: 1, getChannelData: () => new Float32Array([1]) };
    });
    vi.stubGlobal('fetch', fetchAudio);
    vi.stubGlobal('OfflineAudioContext', vi.fn(function () { return { decodeAudioData: decode }; }));

    const retry = renderHook(({ src }) => useAudioWaveform(src), { initialProps: { src: 'audio:retry' as string | undefined } });
    await waitFor(() => expect(retry.result.current.status).toBe('unavailable'));
    retry.rerender({ src: undefined });
    retry.rerender({ src: 'audio:retry' });
    await waitFor(() => expect(retry.result.current.status).toBe('unavailable'));
    retry.rerender({ src: undefined });
    retry.rerender({ src: 'audio:retry' });
    await waitFor(() => expect(retry.result.current.status).toBe('ready'));
    retry.unmount();

    const holding = renderHook(() => useAudioWaveform('audio:held'));
    await waitFor(() => expect(heldSignal).toBeDefined());
    holding.unmount();
    const selections = renderHook(({ src }) => useAudioWaveform(src), { initialProps: { src: 'audio:evict-1' } });
    for (const src of ['audio:evict-2', 'audio:evict-3', 'audio:evict-4', 'audio:evict-5']) {
      selections.rerender({ src });
      await waitFor(() => expect(selections.result.current.status).toBe('ready'));
    }
    expect(heldSignal?.aborted).toBe(true);
    await act(async () => held.resolve(new ArrayBuffer(1)));
    expect(selections.result.current.src).toBe('audio:evict-5');
  });

  it('keeps subscribed analyses alive and aborts evicted decodes after the last subscriber leaves', async () => {
    const decoding = deferred<AudioBuffer>();
    const channels = vi.fn(() => new Float32Array([1]));
    const signals = new Map<string, AbortSignal>();
    const fetchAudio = vi.fn(async (src: string, options: { signal: AbortSignal }) => {
      signals.set(src, options.signal);
      return { ok: true, arrayBuffer: async () => Uint8Array.of(Number(src.slice(-1))).buffer };
    });
    const decode = vi.fn(async (bytes: ArrayBuffer) => {
      if (new Uint8Array(bytes)[0] === 1) return decoding.promise;
      return { numberOfChannels: 1, getChannelData: channels };
    });
    vi.stubGlobal('fetch', fetchAudio);
    vi.stubGlobal('OfflineAudioContext', vi.fn(function () { return { decodeAudioData: decode }; }));

    const hooks = Array.from({ length: 5 }, (_, index) => renderHook(() => useAudioWaveform(`audio:active-${index + 1}`)));
    await waitFor(() => expect(hooks.slice(1).every((hook) => hook.result.current.status === 'ready')).toBe(true));
    expect(decode).toHaveBeenCalledTimes(5);
    expect([...signals.values()].every((signal) => !signal.aborted)).toBe(true);
    hooks[0].unmount();
    expect(signals.get('audio:active-1')?.aborted).toBe(true);
    channels.mockClear();
    await act(async () => decoding.resolve({ numberOfChannels: 1, getChannelData: channels } as unknown as AudioBuffer));
    expect(channels).not.toHaveBeenCalled();
    hooks.slice(1).forEach((hook) => hook.unmount());
  });

});
