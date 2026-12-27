// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { StreamSource } from '@lumacast/stream-model';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useNdi } from '../../../packages/stream-studio/src/application/use-ndi';
import { trackFrameRate } from '../../../packages/stream-studio/src/canvas/track-frame-rate';
import { createNdiFrameWriter } from '../../../packages/stream-studio/src/output/ndi-frame-writer';
import { createNdiVideoReceiver } from '../../../packages/stream-studio/src/output/ndi-video-receiver';
import { createNdiVideoSender } from '../../../packages/stream-studio/src/output/ndi-video-sender';
import { readNdiPort } from '../../../packages/stream-studio/src/output/ndi-port-reader';
import { createSessionPorts } from '../../../packages/stream-studio/src/session-ports';

const test = vi.hoisted(() => ({ port: null as unknown, generator: null as unknown, track: { stream: null as unknown, push: vi.fn(), black: vi.fn(), stop: vi.fn() } }));
vi.mock('../../../packages/stream-studio/src/output/ndi-media-port', () => ({
  waitForNdiMediaPort: async () => test.port, discardNdiMediaPort: vi.fn(),
}));
vi.mock('../../../packages/stream-studio/src/output/ndi-video-track', () => ({
  createNdiVideoTrack: () => test.track, createNdiGeneratorTrack: () => test.generator,
}));

class FakePort extends EventTarget {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  postMessage = vi.fn();
  close = vi.fn();
}
let port: FakePort;
beforeEach(() => { port = new FakePort(); test.port = port; test.track.stream = { getTracks: () => [] }; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const source = { id: 'ndi', kind: 'ndi', ndiSourceName: 'Camera', ndiUrlAddress: '192.168.1.20:5961', captureAudioEnabled: false } as unknown as StreamSource;
const sources = [source];
const activeIds = new Set(['ndi']);
function receive() {
  const api = { startReceive: vi.fn().mockResolvedValue('session'), stopReceive: vi.fn().mockResolvedValue(undefined) };
  const capture = { attachRuntime: vi.fn().mockResolvedValue(undefined), stopRuntime: vi.fn() };
  const hook = renderHook(() => useNdi({ api: api as never, capture: capture as never, programCanvas: { current: null },
    project: null, sources, activeIds, onError: vi.fn() }));
  return { api, hook };
}

it('acknowledges each picture, shows signal loss and recovers', async () => {
  const { api, hook } = receive();
  await waitFor(() => expect(port.onmessage).toBeTruthy());
  // By name only: the address saved with the source changes when the sender restarts.
  expect(api.startReceive).toHaveBeenCalledExactlyOnceWith({ name: 'Camera' }, false);
  const frame = { kind: 'video', width: 1, height: 1, stride: 4, data: new Uint8Array(4) };
  act(() => port.onmessage!({ data: { type: 'frame', frame } }));
  expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'video-received' });
  expect(test.track.push).toHaveBeenCalledExactlyOnceWith(frame);
  expect(hook.result.current.sourceErrors).toEqual({});
  const now = performance.now();
  vi.spyOn(performance, 'now').mockReturnValue(now + 4000);
  await waitFor(() => expect(hook.result.current.sourceErrors.ndi).toContain('signal lost'));
  expect(test.track.black).toHaveBeenCalledOnce();
  act(() => port.onmessage!({ data: { type: 'frame', frame } }));
  expect(hook.result.current.sourceErrors).toEqual({});
  hook.unmount();
  await waitFor(() => expect(api.stopReceive).toHaveBeenCalledExactlyOnceWith('session'));
  expect(port.close).toHaveBeenCalled();
});

it.each([
  ['an error', () => port.onmessage!({ data: { type: 'error', message: 'connection lost' } }), 'connection lost'],
  ['a closed port', () => port.dispatchEvent(new Event('close')), 'The NDI utility process stopped.'],
])('fails the source after %s', async (_name, end, message) => {
  const { api, hook } = receive();
  await waitFor(() => expect(port.onmessage).toBeTruthy());
  act(() => { end(); });
  expect(hook.result.current.sourceErrors.ndi).toBe(message);
  await waitFor(() => expect(api.stopReceive).toHaveBeenCalledOnce());
});

it('sends at most three pictures at once and reports a stalled NDI process', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), fillRect: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(16) }),
  } as never);
  const onError = vi.fn();
  const sender = await createNdiVideoSender(port as never, { width: 2, height: 2 }, onError);
  const program = document.createElement('canvas');
  expect(Array.from({ length: 4 }, () => sender.send(program))).toEqual([true, true, true, false]);
  expect(port.postMessage).toHaveBeenCalledTimes(3);
  port.onmessage!({ data: { type: 'video-sent' } });
  expect(sender.send(program)).toBe(true);
  const now = performance.now();
  vi.spyOn(performance, 'now').mockReturnValue(now + 4000);
  expect(sender.send(program)).toBe(false);
  expect(onError).toHaveBeenCalledOnce();
  expect(port.close).toHaveBeenCalledOnce();
});

it('copies pictures as they are, in order, and draws those it cannot copy', async () => {
  const drawImage = vi.fn();
  const canvas = { getContext: () => ({ drawImage, fillRect: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(16).fill(9) }) }) };
  const write = createNdiFrameWriter(port as never, canvas as never, { width: 2, height: 2 }, vi.fn());
  const sent = () => port.postMessage.mock.calls.map(([{ frame }]) => [frame.format, frame.data[0]]);
  const picture = (value: number, format: string | null, ready: Promise<unknown> = Promise.resolve(), width = 2) => ({
    format, visibleRect: { width, height: 2 }, displayWidth: width, displayHeight: 2,
    copyTo: vi.fn(async (data: Uint8Array) => { await ready; data.fill(value); }),
  }) as never;
  port.postMessage.mockImplementation((message) => { message.frame.data = message.frame.data.slice(); });
  let finish!: () => void;
  const slow = write(picture(1, 'BGRX', new Promise<void>((resolve) => { finish = resolve; })));
  const quick = write(picture(2, 'RGBA'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent()).toEqual([]);
  finish();
  await Promise.all([slow, quick]);
  expect(sent()).toEqual([['BGRA', 1], ['RGBA', 2]]);
  await write(picture(3, 'BGRX', undefined, 4));
  await write(picture(4, null));
  await write(picture(5, 'BGRX', Promise.reject(new Error('Unsupported'))));
  expect(sent().slice(2)).toEqual([['RGBA', 9], ['RGBA', 9], ['RGBA', 9]]);
  expect(drawImage).toHaveBeenCalledTimes(3);
});

it('hands Program frames to the output worker once it is ready', async () => {
  const frames: { close: () => void }[] = [];
  vi.stubGlobal('OffscreenCanvas', class {});
  vi.stubGlobal('VideoFrame', class { close = vi.fn(); constructor() { frames.push(this as never); } });
  const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null as ((event: unknown) => void) | null, onerror: null };
  vi.stubGlobal('Worker', function Worker() { queueMicrotask(() => worker.onmessage!({ data: { type: 'ready' } })); return worker; });
  const onError = vi.fn();
  const sender = await createNdiVideoSender(port as never, { width: 2, height: 2 }, onError);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'open', size: { width: 2, height: 2 } }, [port]);
  sender.send(document.createElement('canvas'));
  expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'frame', frame: frames[0] }, [frames[0]]);
  expect(sender.receiving).toBe(true);
  worker.onmessage!({ data: { type: 'receivers', connected: false } });
  expect(sender.receiving).toBe(false);
  worker.onmessage!({ data: { type: 'error', message: 'lost' } });
  expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('lost'));
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('receives in a worker, which signals the picture and hands over only the sound', async () => {
  const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: null as ((event: unknown) => void) | null, onerror: null };
  vi.stubGlobal('VideoFrame', class {});
  vi.stubGlobal('MediaStream', class { constructor(readonly tracks: unknown[]) {} });
  vi.stubGlobal('Worker', function Worker() { queueMicrotask(() => worker.onmessage!({ data: { type: 'ready' } })); return worker; });
  const writable = {};
  const track = Object.assign(new EventTarget(), { writable, stop: vi.fn() });
  test.generator = track;
  const handlers = { onSignal: vi.fn(), onAudio: vi.fn(), onError: vi.fn() };
  const receiver = await createNdiVideoReceiver(port as never, handlers);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'open', writable }, [writable, port]);
  expect(receiver.stream).toMatchObject({ tracks: [track] });
  worker.onmessage!({ data: { type: 'signal', frameRate: 50 } });
  expect(handlers.onSignal).toHaveBeenCalledExactlyOnceWith(50);
  expect(trackFrameRate(track as never)).toBe(50);
  const sound = { kind: 'audio' };
  worker.onmessage!({ data: { type: 'audio', frame: sound } });
  expect(handlers.onAudio).toHaveBeenCalledExactlyOnceWith(sound);
  receiver.black();
  expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'black' });
  worker.onmessage!({ data: { type: 'error', message: 'connection lost' } });
  worker.onmessage!({ data: { type: 'error', message: 'again' } });
  expect(handlers.onError).toHaveBeenCalledExactlyOnceWith(new Error('connection lost'));
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
});

it('acknowledges every picture but signals only the first, a new rate and now and then', () => {
  const push = vi.fn();
  const handlers = { onSignal: vi.fn(), onAudio: vi.fn(), onError: vi.fn() };
  readNdiPort(port as never, push, handlers);
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const receive = (at: number, frameRateN = 60) => {
    clock.mockReturnValue(at);
    port.onmessage!({ data: { type: 'frame', frame: { kind: 'video', frameRateN, frameRateD: 1 } } });
  };
  receive(0); receive(17); receive(34); receive(50, 30); receive(83, 30); receive(320, 30);
  expect(push).toHaveBeenCalledTimes(6);
  expect(port.postMessage).toHaveBeenCalledTimes(6);
  expect(handlers.onSignal.mock.calls).toEqual([[60], [30], [30]]);
});

it('matches ports by session, before or after the wait, and closes discarded ones', async () => {
  const ports = createSessionPorts('test-port', 'test');
  const arrive = (sessionId: string, opened: unknown, type = 'test-port') => {
    const event = new MessageEvent('message', { data: { source: 'stream-main', type, sessionId }, source: window });
    Object.defineProperty(event, 'ports', { value: [opened] });
    window.dispatchEvent(event);
  };
  const [early, late, unwanted] = [new FakePort(), new FakePort(), new FakePort()];
  arrive('early', new FakePort(), 'other-port');
  arrive('early', early);
  await expect(ports.wait('early')).resolves.toBe(early);
  const waiting = ports.wait('late');
  arrive('late', late);
  await expect(waiting).resolves.toBe(late);
  ports.discard('gone');
  arrive('gone', unwanted);
  expect(unwanted.close).toHaveBeenCalledOnce();
  await expect(ports.wait('gone')).rejects.toThrow('cancelled');
});
