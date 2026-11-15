import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  samples: [] as unknown[],
  duration: 2,
  dispose: vi.fn(),
  hasTrack: true,
  live: 0,
  maxLive: 0,
  inputs: 0,
  abortDuringDuration: null as (() => void) | null,
  destinations: [] as Float32Array[],
}));
vi.mock('mediabunny', () => ({
  ALL_FORMATS: [],
  UrlSource: class {},
  Input: class {
    constructor() { state.inputs += 1; }
    getPrimaryAudioTrack() {
      return Promise.resolve(state.hasTrack ? {
        computeDuration: () => {
          state.abortDuringDuration?.();
          return Promise.resolve(state.duration);
        },
      } : null);
    }
    dispose() { state.dispose(); }
  },
  AudioSampleSink: class {
    async *samples() { for (const sample of state.samples) { state.live += 1; state.maxLive = Math.max(state.maxLive, state.live); yield sample; } }
  },
}));

import { accumulatePeaks, normalizePeaks, streamWaveform } from '../../../../../../apps/chord/renderer/features/timeline/stream-waveform';

function sample(timestamp: number, data: number[], sampleRate = 4, channels = 1, onCopy?: () => void) {
  const close = vi.fn(() => { state.live -= 1; });
  return {
    timestamp, sampleRate, numberOfChannels: channels, numberOfFrames: data.length, close,
    copyTo: (dest: Float32Array) => { state.destinations.push(dest); dest.set(data); onCopy?.(); },
  };
}

afterEach(() => {
  state.samples = [];
  state.duration = 2;
  state.hasTrack = true;
  state.live = 0;
  state.maxLive = 0;
  state.inputs = 0;
  state.abortDuringDuration = null;
  state.destinations = [];
  state.dispose.mockClear();
});

describe('accumulatePeaks / normalizePeaks', () => {
  it('keeps the largest magnitude per bin by timestamp', () => {
    const bins = new Float32Array(2);
    accumulatePeaks(bins, Float32Array.from([0.1, -0.5, 0.2, 0.9]), 0, 2, 2);
    expect([...bins]).toEqual([expect.closeTo(0.5), expect.closeTo(0.9)]);
  });
  it('ignores frames past the end and zero durations', () => {
    const bins = new Float32Array(2);
    accumulatePeaks(bins, Float32Array.from([1, 1, 1, 1]), 5, 2, 2);
    accumulatePeaks(bins, Float32Array.from([1]), 0, 2, 0);
    expect([...bins]).toEqual([0, 0]);
  });
  it('normalises to the loudest bin and tolerates silence', () => {
    expect(normalizePeaks(Float32Array.from([0.25, 0.5]))).toEqual([0.5, 1]);
    expect(normalizePeaks(Float32Array.from([0, 0]))).toEqual([0, 0]);
  });
});

describe('streamWaveform', () => {
  it('folds samples into bins, closing each sample before the next, then disposes the input', async () => {
    const first = sample(0, [0.2, 0.9, 0.1, 0.1]);
    const second = sample(1, [0.8]);
    state.samples = [first, second];
    const peaks = await streamWaveform('lumachord://a', new AbortController().signal, 2);
    expect(peaks[0]).toBe(1);
    expect(peaks[1]).toBeCloseTo(8 / 9);
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
    expect(state.destinations[1]).toBe(state.destinations[0]);
    expect(state.maxLive).toBe(1);
    expect(state.dispose).toHaveBeenCalledOnce();
  });
  it('closes the current sample and input when cancelled during sample copying', async () => {
    const controller = new AbortController();
    const first = sample(0, [1], 4, 1, () => controller.abort());
    const second = sample(1, [1]);
    state.samples = [first, second];
    expect(await streamWaveform('x', controller.signal, 2)).toEqual([]);
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
    expect(state.dispose).toHaveBeenCalledOnce();
  });
  it('does not open a decoder when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await streamWaveform('x', controller.signal)).toEqual([]);
    expect(state.inputs).toBe(0);
  });
  it('stops after metadata when aborted, before requesting samples', async () => {
    const controller = new AbortController();
    state.abortDuringDuration = () => controller.abort();
    const pendingSample = sample(0, [1]);
    state.samples = [pendingSample];
    expect(await streamWaveform('x', controller.signal)).toEqual([]);
    expect(pendingSample.close).not.toHaveBeenCalled();
    expect(state.dispose).toHaveBeenCalledOnce();
  });
  it('rejects when there is no audio track and disposes the input', async () => {
    state.hasTrack = false;
    await expect(streamWaveform('x', new AbortController().signal)).rejects.toThrow('No audio track');
    expect(state.dispose).toHaveBeenCalledOnce();
  });
});
