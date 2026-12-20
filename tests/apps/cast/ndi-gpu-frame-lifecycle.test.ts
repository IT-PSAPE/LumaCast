import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NDI_OUTPUT_HEIGHT, NDI_OUTPUT_WIDTH } from '@lumacast/protocol';
import { GpuFrameQueue, isFullGpuFrame } from '../../../apps/cast/main/ndi/gpu-frame-queue';
import { GpuFrameRefresh } from '../../../apps/cast/main/ndi/gpu-frame-refresh';
import { readGpuFrameMetadata } from '../../../apps/cast/main/ndi/gpu-texture-metadata';
import { stopWorkbenchNdi } from '../../../apps/cast/main/ndi/workbench-ndi-lifecycle';

const result = { conversionDurationMs: 2, sendDurationMs: 3, frameBytes: 400 };
const lease = (id: number) => ({ id, release: vi.fn() });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const dimensions = {
  widgetType: 'frame', pixelFormat: 'bgra',
  codedSize: { width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT },
  visibleRect: { x: 0, y: 0, width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT },
};
const handle = Buffer.alloc(8, 1);
const plane = { fd: 9, stride: 4096, offset: 0, size: 8192 };

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('GPU frame metadata', () => {
  it('accepts modern and legacy platform handles without changing the lease', () => {
    expect(isFullGpuFrame({ ...dimensions, handle: { ioSurface: handle } })).toBe(true);
    expect(isFullGpuFrame({ ...dimensions, handle: null })).toBe(false);
    expect(readGpuFrameMetadata({ ...dimensions, handle: { ioSurface: handle } }, 'darwin'))
      .toEqual({ pixelFormat: 'bgra', textureInfo: { sharedTextureHandle: handle } });
    expect(readGpuFrameMetadata({ ...dimensions, pixelFormat: 'rgba', handle: { ntHandle: handle } }, 'win32'))
      .toEqual({ pixelFormat: 'rgba', textureInfo: { sharedTextureHandle: handle } });
    expect(readGpuFrameMetadata({ ...dimensions, sharedTextureHandle: handle }, 'win32')?.textureInfo)
      .toEqual({ sharedTextureHandle: handle });
    const input = { ...dimensions, handle: { nativePixmap: { planes: [plane], modifier: '0xff' } } };
    expect(readGpuFrameMetadata(input, 'linux')?.textureInfo).toEqual({ planes: [plane], modifier: '255' });
    expect(readGpuFrameMetadata({ ...dimensions, planes: [plane] }, 'linux')?.textureInfo).toEqual({ planes: [plane] });
    expect(readGpuFrameMetadata({ ...dimensions, planes: [plane], modifier: '0' }, 'linux')?.textureInfo)
      .toEqual({ planes: [plane], modifier: '0' });
  });

  it('rejects incomplete, malformed and out-of-bounds metadata', () => {
    for (const value of [null, [], {}, { ...dimensions, widgetType: 'popup' },
      { ...dimensions, pixelFormat: 'rgb' }, { ...dimensions, codedSize: null },
      { ...dimensions, visibleRect: [] }, { ...dimensions, codedSize: { width: 1, height: 1 } },
      { ...dimensions, visibleRect: { ...dimensions.visibleRect, x: 1 } },
      { ...dimensions, visibleRect: { ...dimensions.visibleRect, height: 1 } },
      { ...dimensions, handle: null, sharedTextureHandle: handle },
      { ...dimensions, handle: { ioSurface: Buffer.alloc(7) } },
    ]) expect(readGpuFrameMetadata(value, 'darwin')).toBeNull();
    expect(readGpuFrameMetadata({ ...dimensions, sharedTextureHandle: handle }, 'other')).toBeNull();
    for (const pixmap of [
      null, {}, { planes: [] }, { planes: Array(5).fill(plane) },
      { planes: [{ ...plane, fd: -1 }], modifier: '0' },
      { planes: [{ ...plane, stride: 65537 }], modifier: '0' },
      { planes: [{ ...plane, size: 0 }], modifier: '0' },
      { planes: [{ ...plane, offset: plane.size }], modifier: '0' },
      { planes: [plane] }, { planes: [plane], modifier: '-1' },
      { planes: [plane], modifier: '01' }, { planes: [plane], modifier: '0x10000000000000000' },
    ]) expect(readGpuFrameMetadata({ ...dimensions, handle: { nativePixmap: pixmap } }, 'linux')).toBeNull();
  });
});

describe('GPU frame queue', () => {
  it('paces 30 Hz paints at 30000/1001 and delivers the last paint after the burst', async () => {
    vi.useFakeTimers();
    const start = Date.now();
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - start);
    const submitted: { id: number; at: number }[] = [];
    const queue = new GpuFrameQueue<ReturnType<typeof lease>>(async (frame) => {
      submitted.push({ id: frame.id, at: performance.now() });
      return result;
    }, 0, undefined, 29.97);
    const frames = Array.from({ length: 1002 }, (_, id) => lease(id));
    frames.forEach((frame, index) => setTimeout(() => queue.offer(frame), Math.round(index * 1000 / 30)));
    await vi.advanceTimersByTimeAsync(33_450);
    await queue.flush();
    expect(submitted.at(-1)?.id).toBe(1001);
    expect(submitted.length).toBeLessThan(frames.length);
    expect(submitted.length).toBeGreaterThanOrEqual(999);
    const interval = 1000 * 1001 / 30000;
    submitted.forEach(({ at }, index) => expect(at).toBeGreaterThanOrEqual(index * interval - 1.01));
    for (const frame of frames) expect(frame.release).toHaveBeenCalledOnce();
    await queue.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('delivers the newest pending paint, and cancels the wait on stop or rate change', async () => {
    vi.useFakeTimers();
    const start = Date.now();
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - start);
    const submitted: number[] = [];
    const queue = new GpuFrameQueue<ReturnType<typeof lease>>(async (frame) => {
      submitted.push(frame.id);
      return result;
    }, 0, undefined, 29.97);
    const [first, replaced, last, discarded] = [lease(1), lease(2), lease(3), lease(4)];
    queue.offer(first);
    await vi.advanceTimersByTimeAsync(5);
    queue.offer(replaced);
    await vi.advanceTimersByTimeAsync(5);
    queue.offer(last);
    expect(replaced.release).toHaveBeenCalledOnce();
    expect(submitted).toEqual([1]);
    await vi.advanceTimersByTimeAsync(24);
    expect(submitted).toEqual([1, 3]);
    queue.offer(discarded);
    queue.setFrameRate(120);
    await vi.advanceTimersByTimeAsync(0);
    expect(submitted).toEqual([1, 3, 4]);
    const pending = lease(5);
    queue.offer(pending);
    await queue.stop();
    expect(pending.release).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reanchors after a late paint instead of submitting a catch-up burst', async () => {
    vi.useFakeTimers();
    const start = Date.now();
    let lag = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - start + lag);
    const times: number[] = [];
    const queue = new GpuFrameQueue<ReturnType<typeof lease>>(async () => {
      times.push(performance.now());
      return result;
    }, 0, undefined, 29.97);
    queue.offer(lease(1));
    await queue.flush();
    await vi.advanceTimersByTimeAsync(34);
    lag = 10;
    queue.offer(lease(2));
    await queue.flush();
    queue.offer(lease(3));
    await vi.advanceTimersByTimeAsync(23);
    expect(times).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(12);
    expect(times).toHaveLength(3);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(1000 * 1001 / 30000 - 1);
    await queue.stop();
  });

  it('retains release failures while draining active work and releases each pending lease only once', async () => {
    const active = deferred<typeof result>();
    const failure = new Error('device lost');
    const onReleaseError = vi.fn();
    const queue = new GpuFrameQueue<ReturnType<typeof lease>>(() => active.promise, 0, onReleaseError);
    const first = lease(1), pending = lease(2);
    pending.release.mockImplementation(() => { throw failure; });
    queue.offer(first); queue.offer(pending);
    const stopping = queue.stop();
    const rejected = expect(stopping).rejects.toBe(failure);
    let settled = false;
    void stopping.then(() => { settled = true; }, () => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(pending.release).toHaveBeenCalledOnce();
    active.resolve(result);
    await rejected;
    expect(first.release).toHaveBeenCalledOnce();
    expect(onReleaseError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(queue.report().lastError).toBe('device lost');
    await expect(queue.stop()).rejects.toBe(failure);
    expect(pending.release).toHaveBeenCalledOnce();
  });

  it('continues processing after a replaced lease fails to release', async () => {
    const active = deferred<typeof result>();
    const onReleaseError = vi.fn();
    const submitted: number[] = [];
    const queue = new GpuFrameQueue<ReturnType<typeof lease>>(async (frame) => {
      submitted.push(frame.id);
      return frame.id === 1 ? active.promise : result;
    }, 0, onReleaseError);
    const first = lease(1), replaced = lease(2), newest = lease(3);
    replaced.release.mockImplementation(() => { throw new Error('lost texture'); });
    queue.offer(first); queue.offer(replaced); queue.offer(newest);
    active.resolve(result);
    await queue.flush();
    expect(submitted).toEqual([1, 3]);
    expect(newest.release).toHaveBeenCalledOnce();
    expect(onReleaseError).toHaveBeenCalledOnce();
    await expect(queue.stop()).rejects.toThrow('lost texture');
  });

  it('keeps only the newest pending lease, drains in order and records measured timings', async () => {
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => time += 10);
    const first = deferred<typeof result>();
    const submitted: number[] = [];
    const queue = new GpuFrameQueue<ReturnType<typeof lease>>(async (frame) => {
      submitted.push(frame.id);
      return frame.id === 1 ? first.promise : result;
    }, 1);
    const [a, b, c] = [lease(1), lease(2), lease(3)];
    queue.offer(a); queue.offer(b); queue.offer(c);
    expect(submitted).toEqual([1]);
    expect(b.release).toHaveBeenCalledOnce();
    first.resolve(result);
    await queue.flush();
    expect(submitted).toEqual([1, 3]);
    expect(a.release).toHaveBeenCalledOnce();
    expect(c.release).toHaveBeenCalledOnce();
    expect(queue.report()).toMatchObject({
      received: 3, sent: 2, replaced: 1, failed: 0, measuredFrames: 1,
      conversionP95Ms: 2, sendP95Ms: 3, totalP95Ms: 10, intervalP95Ms: 0, frameBytes: 400, freshFps: 0,
    });
    queue.offer(lease(4));
    await queue.flush();
    expect(queue.report()).toMatchObject({ measuredFrames: 2, intervalP95Ms: 20, freshFps: 50 });
  });

  it('bounds timing history to the most recent frames', async () => {
    let conversionDurationMs = 0;
    const queue = new GpuFrameQueue<ReturnType<typeof lease>>(async () => ({
      ...result, conversionDurationMs: ++conversionDurationMs,
    }), 0);
    for (let index = 0; index < 520; index++) {
      queue.offer(lease(index));
      await queue.flush();
    }
    expect(queue.report()).toMatchObject({ sent: 520, measuredFrames: 520, conversionP95Ms: 495 });
    await queue.stop();
  });

  it('releases failed, discarded, stopped and late leases exactly once and resumes after failure', async () => {
    const active = deferred<typeof result>();
    const submit = vi.fn()
      .mockRejectedValueOnce(new Error('native failure'))
      .mockRejectedValueOnce('unavailable')
      .mockReturnValueOnce(active.promise);
    const queue = new GpuFrameQueue<ReturnType<typeof lease>>(submit, 0);
    const failed = lease(1);
    queue.offer(failed); await queue.flush();
    const failedAgain = lease(2);
    queue.offer(failedAgain); await queue.flush();
    const current = lease(3), discarded = lease(4), pending = lease(5), late = lease(6);
    queue.offer(current); queue.offer(discarded); queue.discardPending(); queue.offer(pending);
    const stopped = queue.stop();
    queue.offer(late);
    expect(queue.report()).toMatchObject({ failed: 2, lastError: 'unavailable', sent: 0, replaced: 0 });
    expect(current.release).not.toHaveBeenCalled();
    active.resolve(result);
    await stopped;
    for (const frame of [failed, failedAgain, current, discarded, pending, late]) expect(frame.release).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledTimes(3);
  });
});

describe('GPU frame refresh', () => {
  it('retries a static scene, deduplicates clock updates and cancels stale generations', () => {
    vi.useFakeTimers();
    const capture = vi.fn(), timeout = vi.fn();
    const refresh = new GpuFrameRefresh(capture, timeout);
    refresh.request('scene1');
    const first = refresh.id;
    vi.advanceTimersByTime(500);
    expect(capture).toHaveBeenCalledTimes(3);
    refresh.request('scene1');
    expect(refresh.id).toBe(first);
    refresh.request('scene2');
    refresh.accept(first);
    vi.advanceTimersByTime(250);
    expect(capture).toHaveBeenCalledTimes(5);
    refresh.accept(refresh.id);
    refresh.request('scene2');
    vi.advanceTimersByTime(6000);
    expect(capture).toHaveBeenCalledTimes(5);
    expect(timeout).not.toHaveBeenCalled();
    refresh.request('scene2', true);
    vi.advanceTimersByTime(5000);
    expect(capture).toHaveBeenCalledTimes(25);
    expect(timeout).toHaveBeenCalledOnce();
    refresh.request('scene2');
    refresh.stop();
    refresh.request('scene3', true);
    expect(capture).toHaveBeenCalledTimes(25);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('workbench NDI shutdown', () => {
  it('attempts every enabled channel when the GPU and first output both fail', async () => {
    const drainFailure = new Error('GPU lost');
    const outputFailure = new Error('Host stopped');
    const service = {
      getOutputState: () => ({ audience: true, stage: true }),
      setOutputEnabled: vi.fn().mockImplementationOnce(() => { throw outputFailure; }),
    };
    const stopped = stopWorkbenchNdi({ stop: async () => { throw drainFailure; } }, service as never);
    await expect(stopped).rejects.toMatchObject({ errors: [drainFailure, outputFailure] });
    expect(service.setOutputEnabled.mock.calls).toEqual([['audience', false], ['stage', false]]);
  });

  it('disables outputs even when GPU shutdown fails and propagates the failure', async () => {
    const failure = new Error('GPU drain failed');
    const service = {
      getOutputState: vi.fn(() => ({ audience: true, stage: true })),
      setOutputEnabled: vi.fn(),
    };
    await expect(stopWorkbenchNdi({ stop: async () => { throw failure; } }, service as never)).rejects.toBe(failure);
    expect(service.setOutputEnabled.mock.calls).toEqual([['audience', false], ['stage', false]]);
    await expect(stopWorkbenchNdi({ stop: async () => { throw failure; } }, null)).rejects.toBe(failure);
  });

  it('drains GPU leases before disabling only enabled outputs', async () => {
    const draining = deferred<void>();
    const gpu = { stop: vi.fn(() => draining.promise) };
    const service = {
      getOutputState: vi.fn(() => ({ audience: true, stage: false })),
      setOutputEnabled: vi.fn(),
    };
    const stopped = stopWorkbenchNdi(gpu, service as never);
    expect(service.getOutputState).not.toHaveBeenCalled();
    draining.resolve();
    await stopped;
    expect(service.setOutputEnabled).toHaveBeenCalledExactlyOnceWith('audience', false);
    await expect(stopWorkbenchNdi(null, null)).resolves.toBeUndefined();
  });
});
