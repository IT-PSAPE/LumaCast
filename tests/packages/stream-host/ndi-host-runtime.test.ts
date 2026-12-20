import { describe, expect, it, vi } from 'vitest';
import { createNdiHostRuntime, type NdiNativeApi } from '../../../packages/stream-host/src/ndi-host-runtime';

const settings = { senderName: 'test', width: 2, height: 2, frameRateN: 120, frameRateD: 1 };
const video = { requestId: '2', type: 'sendVideo' as const, senderName: 'test', width: 2, height: 2, data: new Uint8Array(16) };
const audio = { requestId: '3', type: 'sendAudio' as const, senderName: 'test', sampleRate: 48000, channels: 2,
  samplesPerChannel: 1, data: new Float32Array(2) };

describe('Stream NDI host', () => {
  it('keeps audio available during a video send and waits for video before destroying', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const native = { initializeSender: vi.fn(), sendRgbaFrameAsync: vi.fn(() => pending), sendAudioFrame: vi.fn(), destroySender: vi.fn() };
    const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
    await host.handle({ requestId: '1', type: 'startSend', settings });
    const sending = host.handle(video);
    await expect(host.handle(video)).rejects.toThrow('busy');
    await host.handle(audio);
    expect(native.sendAudioFrame).toHaveBeenCalledOnce();
    const stopping = host.handle({ requestId: '4', type: 'stopSend', senderName: 'test' });
    expect(native.destroySender).not.toHaveBeenCalled();
    await expect(host.handle({ requestId: '5', type: 'startSend', settings })).rejects.toThrow('Only one');
    finish();
    await Promise.all([sending, stopping]);
    expect(native.destroySender).toHaveBeenCalledOnce();
  });

  it('supports legacy addons and releases the sender after a failed video job', async () => {
    const legacy = { initializeSender: vi.fn(), sendRgbaFrame: vi.fn(), sendAudioFrame: vi.fn(), destroySender: vi.fn() };
    const host = createNdiHostRuntime(() => legacy as unknown as NdiNativeApi);
    await host.handle({ requestId: '1', type: 'startSend', settings });
    await host.handle(video);
    expect(legacy.sendRgbaFrame).toHaveBeenCalledOnce();
    await host.handle({ requestId: '4', type: 'destroy' });
    expect(legacy.destroySender).toHaveBeenCalledOnce();

    const native = { ...legacy, sendRgbaFrameAsync: vi.fn().mockRejectedValue(new Error('send failed')) };
    const failing = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
    await failing.handle({ requestId: '1', type: 'startSend', settings });
    await expect(failing.handle(video)).rejects.toThrow('send failed');
    await failing.handle({ requestId: '4', type: 'stopSend', senderName: 'test' });
  });

  it('reports cumulative native audio drops without stopping or flooding the sender', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    const native = { initializeSender: vi.fn(), sendAudioFrame: vi.fn(), getDroppedAudioFrames: vi.fn().mockReturnValueOnce(1)
      .mockReturnValueOnce(3).mockReturnValueOnce(4), destroySender: vi.fn() };
    try {
      const host = createNdiHostRuntime(() => native as unknown as NdiNativeApi);
      await host.handle({ requestId: '1', type: 'startSend', settings });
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
