// @vitest-environment jsdom
import type { StreamNdiAPI } from '@lumacast/stream-model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takeCameraStill } from '../../../packages/stream-studio/src/features/capture/camera-still';
import { cameraCaptureConstraints } from '../../../packages/stream-studio/src/features/capture/camera-capture-settings';
import { takeNdiStill } from '../../../packages/stream-studio/src/output/ndi-still';
import { createStillQueue, type Still } from '../../../packages/stream-studio/src/shared/stills';

const ports = vi.hoisted(() => ({ wait: vi.fn(), discard: vi.fn() }));
vi.mock('../../../packages/stream-studio/src/output/ndi-media-port', () => ({ waitForNdiMediaPort: ports.wait, discardNdiMediaPort: ports.discard }));

const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the still queue', () => {
  /** Opens at once, and closes only when told to. */
  function opener() {
    const open = new Map<string, { signal: AbortSignal; close: (still: Still) => void }>();
    const take = vi.fn((item: string, signal: AbortSignal) => new Promise<Still>((resolve) => {
      open.set(item, { signal, close: (still) => { open.delete(item); resolve(still); } });
    }));
    return { open, take };
  }

  it('takes at most two at a time, in order', async () => {
    const { open, take } = opener();
    const onStill = vi.fn();
    createStillQueue(2)(['a', 'b', 'c'], take, onStill);
    expect([...open.keys()]).toEqual(['a', 'b']);
    open.get('b')!.close('picture b');
    await settle();
    expect([...open.keys()]).toEqual(['a', 'c']);
    expect(onStill.mock.calls).toEqual([['b', 'picture b']]);
  });

  it('gives up on a silent item after a few seconds and goes on once that has closed', async () => {
    const { open, take } = opener();
    const onStill = vi.fn();
    createStillQueue(1)(['silent', 'next'], take, onStill);
    await vi.advanceTimersByTimeAsync(4900);
    expect(onStill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(onStill.mock.calls).toEqual([['silent', null]]);
    expect(open.get('silent')!.signal.aborted).toBe(true);
    expect(open.has('next')).toBe(false);
    open.get('silent')!.close('too late');
    await settle();
    expect(open.has('next')).toBe(true);
    expect(onStill).toHaveBeenCalledOnce();
  });

  it('goes on after a refusal', async () => {
    const onStill = vi.fn();
    createStillQueue(1)(['busy', 'free'], async (item) => { if (item === 'busy') throw new Error('in use'); return 'picture'; }, onStill);
    await settle();
    expect(onStill.mock.calls).toEqual([['busy', null], ['free', 'picture']]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends everything when stopped, and lets a new round in only as the old one closes', async () => {
    const { open, take } = opener();
    const onStill = vi.fn();
    const queue = createStillQueue(2);
    const stop = queue(['a', 'b', 'c'], take, onStill);
    stop();
    expect([...open.values()].every(({ signal }) => signal.aborted)).toBe(true);
    queue(['d', 'e'], take, onStill);
    expect([...open.keys()]).toEqual(['a', 'b']);
    open.get('a')!.close('late');
    await settle();
    expect([...open.keys()]).toEqual(['b', 'd']);
    open.get('b')!.close(null);
    open.get('d')!.close('picture d');
    await settle();
    open.get('e')!.close('picture e');
    await settle();
    expect(take.mock.calls.map(([item]) => item)).toEqual(['a', 'b', 'd', 'e']);
    expect(onStill.mock.calls).toEqual([['d', 'picture d'], ['e', 'picture e']]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** Every drawn picture is as bright as its frame, and becomes a data URL that names the frame. */
function stubDrawing() {
  let drawn: { name?: string; light?: number } = {};
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: (picture: typeof drawn) => { drawn = picture; },
    getImageData: (_x: number, _y: number, width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4).fill(drawn.light ?? 0) }),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => `data:${drawn.name}`);
}

describe('a camera still', () => {
  const camera = { deviceId: 'cam-1', label: 'Camera' };
  const frame = (name: string, light: number) => ({ name, light, displayWidth: 1920, displayHeight: 1080, close: vi.fn() });
  let frames: ReturnType<typeof frame>[];
  let readers: { cancel: ReturnType<typeof vi.fn> }[];
  const track = (deviceId = 'cam-1') => ({ readyState: 'live', getSettings: () => ({ deviceId }), stop: vi.fn() });
  const stream = (video: ReturnType<typeof track>) => ({ getVideoTracks: () => [video], getTracks: () => [video] }) as unknown as MediaStream;
  const getUserMedia = vi.fn();

  beforeEach(() => {
    stubDrawing();
    frames = [];
    readers = [];
    getUserMedia.mockReset();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('MediaStreamTrackProcessor', class {
      readable = { getReader: () => {
        let end: (() => void) | undefined;
        const reader = {
          cancel: vi.fn(async () => end?.()),
          // One frame each 100 ms, then silence.
          read: () => new Promise((resolve) => {
            end = () => resolve({ done: true });
            const value = frames.shift();
            if (value) setTimeout(() => resolve({ value, done: false }), 100);
          }),
        };
        readers.push(reader);
        return reader;
      } };
    });
  });

  it('comes from the stream a source already runs, which stays open', async () => {
    const running = track();
    frames.push(frame('live', 0));
    const still = takeCameraStill(camera, [stream(track('other')), stream(running)], new AbortController().signal);
    await vi.advanceTimersByTimeAsync(100);
    await expect(still).resolves.toBe('data:live');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(running.stop).not.toHaveBeenCalled();
    expect(readers[0]!.cancel).toHaveBeenCalled();
  });

  it('opens any other camera as a source would, skips its first dark frames and closes it', async () => {
    const opened = track();
    getUserMedia.mockResolvedValue(stream(opened));
    const all = [...Array.from({ length: 3 }, () => frame('unsettled', 200)), ...Array.from({ length: 4 }, () => frame('dark', 4)), frame('bright', 90)];
    frames.push(...all);
    const still = takeCameraStill(camera, [stream(track('other'))], new AbortController().signal);
    await vi.advanceTimersByTimeAsync(800);
    await expect(still).resolves.toBe('data:bright');
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith(cameraCaptureConstraints('cam-1'));
    expect(opened.stop).toHaveBeenCalled();
    expect(all.every(({ close }) => close.mock.calls.length === 1)).toBe(true);
  });

  it('shows a camera that stays dark as it is', async () => {
    getUserMedia.mockResolvedValue(stream(track()));
    frames.push(...Array.from({ length: 25 }, () => frame('dark', 0)));
    const still = takeCameraStill(camera, [], new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2100);
    await expect(still).resolves.toBe('data:dark');
  });

  it('closes the camera the moment it is stopped, also when it opens after that', async () => {
    const opened = track();
    getUserMedia.mockResolvedValue(stream(opened));
    const stop = new AbortController();
    const still = takeCameraStill(camera, [], stop.signal);
    await settle();
    expect(opened.stop).not.toHaveBeenCalled();
    stop.abort();
    expect(opened.stop).toHaveBeenCalled();
    await expect(still).resolves.toBeNull();

    const late = track();
    getUserMedia.mockResolvedValue(stream(late));
    await expect(takeCameraStill(camera, [], stop.signal)).resolves.toBeNull();
    expect(late.stop).toHaveBeenCalled();
  });
});

describe('an NDI still', () => {
  const sender = { name: 'STUDIO (Balcony)', urlAddress: '10.0.0.5:5961' };
  class FakePort extends EventTarget { onmessage: ((event: { data: unknown }) => void) | null = null; postMessage = vi.fn(); close = vi.fn(); }
  let port: FakePort;
  let api: { startReceive: ReturnType<typeof vi.fn>; stopReceive: ReturnType<typeof vi.fn> };
  const take = (signal = new AbortController().signal) => takeNdiStill(api as unknown as StreamNdiAPI, sender, signal);

  beforeEach(() => {
    stubDrawing();
    vi.stubGlobal('VideoFrame', class { name = 'sender'; close = vi.fn(); });
    port = new FakePort();
    ports.wait.mockReset().mockResolvedValue(port);
    api = { startReceive: vi.fn().mockResolvedValue('session'), stopReceive: vi.fn().mockResolvedValue(undefined) };
  });

  it('asks for the small picture without sound, takes the first one and closes the receiver', async () => {
    const still = take();
    await settle();
    expect(api.startReceive).toHaveBeenCalledExactlyOnceWith(sender, false, 'lowest');
    expect(api.stopReceive).not.toHaveBeenCalled();
    port.onmessage!({ data: { type: 'frame', frame: { kind: 'video', format: 'I422', width: 2, height: 2, stride: 2, frameRateN: 30, frameRateD: 1, data: new Uint8Array(8) } } });
    await expect(still).resolves.toBe('data:sender');
    expect(port.close).toHaveBeenCalledOnce();
    expect(api.stopReceive).toHaveBeenCalledExactlyOnceWith('session');
  });

  it.each([
    ['is stopped', (stop: AbortController) => stop.abort()],
    ['reports an error', () => port.onmessage!({ data: { type: 'error', message: 'lost' } })],
    ['loses its NDI process', () => port.dispatchEvent(new Event('close'))],
  ])('closes the receiver without a picture when it %s', async (_name, end) => {
    const stop = new AbortController();
    const still = take(stop.signal);
    await settle();
    end(stop);
    await expect(still).resolves.toBeNull();
    expect(port.close).toHaveBeenCalledOnce();
    expect(api.stopReceive).toHaveBeenCalledExactlyOnceWith('session');
  });

  it('closes a receiver that opens only after it was stopped, or never gets its port', async () => {
    const stop = new AbortController();
    const still = take(stop.signal);
    stop.abort();
    await expect(still).resolves.toBeNull();
    expect(api.stopReceive).toHaveBeenCalledOnce();
    ports.wait.mockRejectedValue(new Error('did not open'));
    await expect(take()).rejects.toThrow('did not open');
    expect(api.stopReceive).toHaveBeenCalledTimes(2);
  });
});
