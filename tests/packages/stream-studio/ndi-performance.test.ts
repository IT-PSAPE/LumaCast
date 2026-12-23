import { describe, expect, it, vi } from 'vitest';
import { NdiAudioQueue } from '../../../packages/stream-studio/src/output/ndi-audio-queue';
import { drawNdiProgramFrame, ndiAudioChannels, ndiFormatFps, ndiOutputFormat, ndiOutputFrameRate, ndiOutputRateRatio, ndiOutputSize, ndiVideoRgba, nextNdiFrameDeadline, sameNdiOutputFormat } from '../../../packages/stream-studio/src/output/ndi-media';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function audio(value: number) {
  return { data: Float32Array.of(value), sampleRate: 48000, channels: 1, samplesPerChannel: 1 };
}

describe('NDI frame handling', () => {
  it('keeps 30, 60 and 120 fps and bounds invalid rates', () => {
    expect([30, 60, 120].map(ndiOutputFrameRate)).toEqual([30, 60, 120]);
    expect([NaN, Infinity, 0, 240].map(ndiOutputFrameRate)).toEqual([30, 30, 1, 120]);
    expect(ndiOutputSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
  });

  it('uses standard NTSC ratios and exact integer rates', () => {
    expect([29.97, 59.94, 119.88].map(ndiOutputRateRatio)).toEqual([
      { frameRateN: 30000, frameRateD: 1001 },
      { frameRateN: 60000, frameRateD: 1001 },
      { frameRateN: 120000, frameRateD: 1001 },
    ]);
    expect([30, 60, 120, 29.5].map(ndiOutputRateRatio)).toEqual([
      { frameRateN: 30, frameRateD: 1 }, { frameRateN: 60, frameRateD: 1 },
      { frameRateN: 120, frameRateD: 1 }, { frameRateN: 59, frameRateD: 2 },
    ]);
    expect(ndiOutputRateRatio(23.98)).toEqual({ frameRateN: 24000, frameRateD: 1001 });
    expect(ndiFormatFps({ width: 1920, height: 1080, frameRateN: 30000, frameRateD: 1001 })).toBe(29.97);
  });

  it('compares effective output formats after size and rate limits', () => {
    const original = ndiOutputFormat({ width: 1920, height: 1080, frameRate: 29.97 });
    expect(sameNdiOutputFormat(original, ndiOutputFormat({ width: 3840, height: 2160, frameRate: 30000 / 1001 }))).toBe(true);
    expect(sameNdiOutputFormat(original, ndiOutputFormat({ width: 1280, height: 720, frameRate: 59.94 }))).toBe(false);
    expect(sameNdiOutputFormat(original, ndiOutputFormat({ width: 1920, height: 1080, frameRate: 30 }))).toBe(false);
  });

  it('fits changed Program aspect ratios inside the active sender with black bars', () => {
    const drawing = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() };
    const context = drawing as unknown as CanvasRenderingContext2D;
    const fourThree = { width: 1440, height: 1080 } as HTMLCanvasElement;
    const wide = { width: 1920, height: 1080 } as HTMLCanvasElement;
    expect(drawNdiProgramFrame(context, fourThree, wide)).toBe(true);
    expect(drawing.fillStyle).toBe('#000000');
    expect(drawing.fillRect).toHaveBeenCalledWith(0, 0, 1920, 1080);
    expect(drawing.drawImage).toHaveBeenLastCalledWith(fourThree, 240, 0, 1440, 1080);
    expect(drawing.fillRect.mock.invocationCallOrder[0]).toBeLessThan(drawing.drawImage.mock.invocationCallOrder[0]!);
    drawing.fillRect.mockClear();
    drawing.drawImage.mockClear();
    expect(drawNdiProgramFrame(context, wide, fourThree)).toBe(true);
    expect(drawing.fillRect).toHaveBeenCalledWith(0, 0, 1440, 1080);
    expect(drawing.drawImage).toHaveBeenCalledWith(wide, 0, 135, 1440, 810);
  });

  it('draws matching aspect ratios directly and ignores an empty Program', () => {
    const drawing = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() };
    const context = drawing as unknown as CanvasRenderingContext2D;
    const program = { width: 1280, height: 720 } as HTMLCanvasElement;
    expect(drawNdiProgramFrame(context, program, { width: 1920, height: 1080 })).toBe(true);
    expect(drawing.drawImage).toHaveBeenCalledWith(program, 0, 0, 1920, 1080);
    expect(drawing.fillRect).not.toHaveBeenCalled();
    expect(drawNdiProgramFrame(context, { width: 0, height: 720 } as HTMLCanvasElement, program)).toBe(false);
    expect(drawing.drawImage).toHaveBeenCalledTimes(1);
  });

  it('uses the original deadline and skips elapsed slots', () => {
    expect(nextNdiFrameDeadline(100, 105, 10)).toEqual({ deadline: 110, skipped: 0 });
    expect(nextNdiFrameDeadline(100, 115, 10)).toEqual({ deadline: 110, skipped: 0 });
    expect(nextNdiFrameDeadline(100, 145, 10)).toEqual({ deadline: 140, skipped: 3 });
  });

  it('converts aligned padded and unaligned BGRA views without changing alpha', () => {
    const storage = Uint8Array.of(1, 2, 3, 4, 99, 99, 99, 99, 5, 6, 7, 8, 99, 99, 99, 99);
    const frame = { kind: 'video' as const, width: 1, height: 2, stride: 8, frameRateN: 60, frameRateD: 1, data: storage };
    expect([...ndiVideoRgba(frame)]).toEqual([3, 2, 1, 4, 7, 6, 5, 8]);
    const unaligned = Uint8Array.of(0, ...storage).subarray(1);
    expect([...ndiVideoRgba({ ...frame, data: unaligned })]).toEqual([3, 2, 1, 4, 7, 6, 5, 8]);
    expect(() => ndiVideoRgba({ ...frame, stride: 3 })).toThrow('Invalid NDI video');
  });

  it('validates and sanitizes planar audio', () => {
    const frame = { kind: 'audio' as const, sampleRate: 48000, channels: 2, samplesPerChannel: 2,
      channelStrideBytes: 12, data: Float32Array.of(2, NaN, 5, -2, 0.5) };
    expect(ndiAudioChannels(frame).map((channel) => [...channel])).toEqual([[1, 0], [-1, 0.5]]);
    expect(() => ndiAudioChannels({ ...frame, channelStrideBytes: 4 })).toThrow('Invalid NDI audio');
  });
});

describe('NDI audio queue', () => {
  it('sends every packet in order when acknowledgements are slow', async () => {
    const first = deferred();
    const send = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const error = vi.fn();
    const queue = new NdiAudioQueue(send, error);
    queue.enqueue(audio(1)); queue.enqueue(audio(2)); queue.enqueue(audio(3));
    expect(send).toHaveBeenCalledTimes(1);
    first.resolve();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    await queue.close();
    expect(send.mock.calls.map(([frame]) => frame.data[0])).toEqual([1, 2, 3]);
    expect(error).not.toHaveBeenCalled();
  });

  it('skips the oldest waiting sound while the host is held up, then carries on', async () => {
    const first = deferred();
    const send = vi.fn(() => first.promise);
    const error = vi.fn();
    const queue = new NdiAudioQueue(send, error, 3);
    for (let value = 1; value <= 6; value += 1) queue.enqueue(audio(value));
    first.resolve();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    queue.enqueue(audio(7));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(4));
    expect(send.mock.calls.map(([frame]) => frame.data[0])).toEqual([1, 5, 6, 7]);
    expect(error).not.toHaveBeenCalled();
  });

  it('cancels pending work on close', async () => {
    const first = deferred();
    const send = vi.fn(() => first.promise);
    const queue = new NdiAudioQueue(send, vi.fn());
    queue.enqueue(audio(1)); queue.enqueue(audio(2));
    const closing = queue.close();
    first.resolve();
    await closing;
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('reports a failed send once and rejects further work', async () => {
    const failure = new Error('host stopped');
    const send = vi.fn().mockRejectedValue(failure);
    const error = vi.fn();
    const queue = new NdiAudioQueue(send, error);
    queue.enqueue(audio(1));
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(failure));
    await queue.close();
    queue.enqueue(audio(2));
    expect(send).toHaveBeenCalledOnce();
  });
});
