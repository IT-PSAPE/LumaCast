import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const stream = vi.hoisted(() => ({ streamWaveform: vi.fn() }));
vi.mock('../../../../../../apps/chord/renderer/features/timeline/stream-waveform', () => stream);

import { useAudioWaveform } from '../../../../../../apps/chord/renderer/features/timeline/use-audio-waveform';

afterEach(() => { vi.unstubAllGlobals(); stream.streamWaveform.mockReset(); });

describe('useAudioWaveform', () => {
  it('uses streamed peaks without fetching the whole file', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    stream.streamWaveform.mockResolvedValue([0.5, 1]);
    const { result } = renderHook(() => useAudioWaveform('lumachord://stream-ok'));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.peaks).toEqual([0.5, 1]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to whole-file decode when streaming fails', async () => {
    stream.streamWaveform.mockRejectedValue(new Error('unsupported codec'));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));
    vi.stubGlobal('OfflineAudioContext', class {
      decodeAudioData = async () => ({ numberOfChannels: 1, getChannelData: () => Float32Array.from([0, 0.5, 1, 0.25]) });
    });
    const { result } = renderHook(() => useAudioWaveform('lumachord://stream-fail'));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.peaks.length).toBeGreaterThan(0);
  });

  it('reports unavailable when both paths fail', async () => {
    stream.streamWaveform.mockRejectedValue(new Error('x'));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    const { result } = renderHook(() => useAudioWaveform('lumachord://both-fail'));
    await waitFor(() => expect(result.current.status).toBe('unavailable'));
  });
});
