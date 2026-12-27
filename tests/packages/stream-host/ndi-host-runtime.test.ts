import { describe, expect, it, vi } from 'vitest';
import { createNdiHostRuntime, type NdiNativeApi } from '../../../packages/stream-host/src/ndi-host-runtime';

const settings = { senderName: 'test', width: 2, height: 2, frameRateN: 120, frameRateD: 1 };
const picture = { type: 'video', frame: { width: 2, height: 2, format: 'BGRA', data: new Uint8Array(16) } };
const audio = { requestId: '3', type: 'sendAudio' as const, senderName: 'test', sampleRate: 48000, channels: 2,
  samplesPerChannel: 1, data: new Float32Array(2) };
const startReceive = { requestId: '1', type: 'startReceive' as const, source: { name: 'camera' }, includeAudio: true, bandwidth: 'highest' as const };

function mediaPort() {
  const listeners: Record<string, (event: { data: unknown }) => void> = {};
  return {
    on: vi.fn((event: string, listener: (event: { data: unknown }) => void) => { listeners[event] = listener; }),
    postMessage: vi.fn<(message: { type: string; frame?: { id: number } }) => void>(), start: vi.fn(), close: vi.fn(),
    receive: (data: unknown) => listeners.message!({ data }), disconnect: () => listeners.close!({ data: undefined }),
  };
}

const videoFrame = (id: number) => ({ kind: 'video', id, width: 2, height: 2, stride: 8, frameRateN: 60, frameRateD: 1, data: new Uint8Array(16) });
const audioFrame = (id: number, channels = 2) => ({ kind: 'audio', id, sampleRate: 48000, channels, samplesPerChannel: 1, channelStrideBytes: 4, data: new Float32Array(channels) });

/** Deliver the frames as fast as they are read, then stay silent. */
function receiver(frames: unknown[]) {
  return { createReceiver: vi.fn(async () => 'native'), destroyReceiver: vi.fn(async () => undefined),
    receiveFrame: vi.fn(async () => {
      const next = frames.shift() ?? null;
      if (next instanceof Error) throw next;
      return next;
    }) };
}

describe('Stream NDI host', () => {
  it('drains the receiver, keeps only the newest waiting picture and forwards all audio in order', async () => {
    const frames: unknown[] = [videoFrame(1), audioFrame(2), videoFrame(3), videoFrame(4), audioFrame(5), videoFrame(6), audioFrame(7, 32)];
    const native = receiver(frames);
    const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
    const port = mediaPort();
    await host.handle(startReceive, port);
    await vi.waitFor(() => expect(native.receiveFrame.mock.calls.length).toBeGreaterThan(8));
    const sent = () => port.postMessage.mock.calls.map(([message]) => message.frame?.id);
    expect(sent()).toEqual([1, 2, 3, 5]);
    expect(native.createReceiver).toHaveBeenCalledExactlyOnceWith(startReceive.source, { includeAudio: true, videoFormat: 'I422', bandwidth: 'highest' });
    port.receive({ type: 'video-received' });
    expect(sent()).toEqual([1, 2, 3, 5, 6]);
    port.receive({ type: 'video-received' });
    port.receive({ type: 'video-received' });
    expect(sent()).toEqual([1, 2, 3, 5, 6]);
    await host.handle({ requestId: '2', type: 'stopReceive', receiverId: 'native' });
    expect(native.destroyReceiver).toHaveBeenCalledExactlyOnceWith('native');
    expect(port.close).toHaveBeenCalledOnce();
    const reads = native.receiveFrame.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(native.receiveFrame.mock.calls.length).toBe(reads);
  });

  it('keeps listening after the sender drops out, so its picture returns by itself', async () => {
    const native = receiver([videoFrame(1), new Error('NDI receiver lost its connection to the source.'), videoFrame(2)]);
    const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
    const port = mediaPort();
    await host.handle(startReceive, port);
    await vi.waitFor(() => expect(port.postMessage.mock.calls.map(([message]) => message.frame?.id)).toEqual([1, 2]));
    await host.handle({ requestId: '2', type: 'stopReceive', receiverId: 'native' });
  });

  it('counts previews apart from live receivers and asks for them small', async () => {
    let opened = 0;
    const native = { ...receiver([]), createReceiver: vi.fn(async () => `native-${++opened}`) };
    const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
    const start = (bandwidth: 'highest' | 'lowest') => host.handle({ ...startReceive, includeAudio: false, bandwidth }, mediaPort());
    await start('lowest');
    await start('lowest');
    expect(native.createReceiver).toHaveBeenLastCalledWith(startReceive.source, { includeAudio: false, videoFormat: 'I422', bandwidth: 'lowest' });
    await expect(start('lowest')).rejects.toThrow('Too many');
    for (let live = 0; live < 8; live++) await start('highest');
    await expect(start('highest')).rejects.toThrow('Too many');
    await host.handle({ requestId: '2', type: 'stopReceive', receiverId: 'native-1' });
    await expect(start('lowest')).resolves.toBe('native-11');
    await host.handle({ requestId: '3', type: 'destroy' });
  });

  it('stops reading when the window goes away without stopping the session', async () => {
    const native = receiver([]);
    const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
    const port = mediaPort();
    await host.handle(startReceive, port);
    port.disconnect();
    const reads = native.receiveFrame.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(native.receiveFrame.mock.calls.length).toBe(reads);
    await host.handle({ requestId: '2', type: 'stopReceive', receiverId: 'native' });
    expect(native.destroyReceiver).toHaveBeenCalledOnce();
  });

  it('reports a lost receiver once and stops reading it', async () => {
    const native = receiver([new Error('connection lost')]);
    const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
    const port = mediaPort();
    await host.handle(startReceive, port);
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'error', message: 'connection lost' }));
    expect(native.receiveFrame).toHaveBeenCalledOnce();
  });

  it('keeps audio available during a video send and waits for video before destroying', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const native = { initializeSender: vi.fn(), sendRgbaFrameAsync: vi.fn(() => pending), sendAudioFrame: vi.fn(), destroySender: vi.fn() };
    const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
    const port = mediaPort();
    await host.handle({ requestId: '1', type: 'startSend', settings }, port);
    for (let i = 0; i < 4; i++) port.receive(picture);
    expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'error', message: 'The NDI video sender is busy.' });
    await host.handle(audio);
    expect(native.sendAudioFrame).toHaveBeenCalledOnce();
    const stopping = host.handle({ requestId: '4', type: 'stopSend', senderName: 'test' });
    expect(native.destroySender).not.toHaveBeenCalled();
    await expect(host.handle({ requestId: '5', type: 'startSend', settings }, mediaPort())).rejects.toThrow('Only one');
    finish();
    await stopping;
    expect(native.sendRgbaFrameAsync).toHaveBeenCalledExactlyOnceWith('test', picture.frame.data, 2, 2, 'BGRA');
    expect(native.destroySender).toHaveBeenCalledOnce();
    expect(port.close).toHaveBeenCalledOnce();
  });

  it('acknowledges pictures from legacy addons and rejects the wrong size', async () => {
    const legacy = { initializeSender: vi.fn(), sendRgbaFrame: vi.fn(), sendAudioFrame: vi.fn(), destroySender: vi.fn() };
    const host = createNdiHostRuntime(() => legacy as unknown as NdiNativeApi);
    const port = mediaPort();
    await host.handle({ requestId: '1', type: 'startSend', settings }, port);
    port.receive(picture);
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'video-sent' }));
    expect(legacy.sendRgbaFrame).toHaveBeenCalledOnce();
    port.receive({ type: 'video', frame: { width: 4, height: 2, data: new Uint8Array(32) } });
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error' })));
    expect(legacy.sendRgbaFrame).toHaveBeenCalledOnce();
    await host.handle({ requestId: '4', type: 'destroy' });
    expect(legacy.destroySender).toHaveBeenCalledOnce();
  });

  it('says whether anyone receives the output, each time that changes', async () => {
    vi.useFakeTimers();
    try {
      const native = { initializeSender: vi.fn(), destroySender: vi.fn(), getSenderConnections: vi.fn(() => 0) };
      const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
      const port = mediaPort();
      await host.handle({ requestId: '1', type: 'startSend', settings }, port);
      expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'receivers', connected: false });
      native.getSenderConnections.mockReturnValue(2);
      vi.advanceTimersByTime(1000);
      expect(port.postMessage.mock.calls.slice(1)).toEqual([[{ type: 'receivers', connected: true }]]);
      // A runtime that cannot count them may have some.
      native.getSenderConnections.mockReturnValue(-1);
      vi.advanceTimersByTime(1000);
      expect(port.postMessage).toHaveBeenCalledTimes(2);
      await host.handle({ requestId: '4', type: 'stopSend', senderName: 'test' });
      const checks = native.getSenderConnections.mock.calls.length;
      vi.advanceTimersByTime(1000);
      expect(native.getSenderConnections).toHaveBeenCalledTimes(checks);
    } finally { vi.useRealTimers(); }
  });

  it('releases the sender after a failed video job', async () => {
    const native = { initializeSender: vi.fn(), sendRgbaFrameAsync: vi.fn().mockRejectedValue(new Error('send failed')), destroySender: vi.fn() };
    const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
    const port = mediaPort();
    await host.handle({ requestId: '1', type: 'startSend', settings }, port);
    port.receive(picture);
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'error', message: 'send failed' }));
    await host.handle({ requestId: '4', type: 'stopSend', senderName: 'test' });
    expect(native.destroySender).toHaveBeenCalledOnce();
  });

  it('reports cumulative native audio drops without stopping or flooding the sender', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    const native = { initializeSender: vi.fn(), sendAudioFrame: vi.fn(), getDroppedAudioFrames: vi.fn().mockReturnValueOnce(1)
      .mockReturnValueOnce(3).mockReturnValueOnce(4), destroySender: vi.fn() };
    try {
      const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
      await host.handle({ requestId: '1', type: 'startSend', settings }, mediaPort());
      await host.handle(audio);
      now.mockReturnValue(200);
      await host.handle(audio);
      expect(warn).toHaveBeenCalledTimes(1);
      now.mockReturnValue(5100);
      await host.handle(audio);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[1]?.[0]).toContain('3 audio frames dropped (4 total)');
      expect(native.sendAudioFrame).toHaveBeenCalledTimes(3);
      await host.handle({ requestId: '4', type: 'stopSend', senderName: 'test' });
    } finally { warn.mockRestore(); now.mockRestore(); }
  });
});
