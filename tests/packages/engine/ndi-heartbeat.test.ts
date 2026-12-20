import { performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NdiService } from '@lumacast/engine';
import { createDefaultNdiOutputConfigs, NDI_OUTPUT_HEIGHT, NDI_OUTPUT_ORDER, NDI_OUTPUT_WIDTH } from '@lumacast/protocol';
import type { NdiGpuFrameResult, NdiOutputName } from '@lumacast/protocol';

const gpuResult: NdiGpuFrameResult = { conversionDurationMs: 1, sendDurationMs: 1, frameBytes: 1920 * 1080 * 4 };
const handle = { platform: 'darwin' as const, surfaceId: 1 };
const services: NdiService[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
  const startedAt = Date.now();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - startedAt);
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  for (const service of services.splice(0)) service.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function createService(configs = createDefaultNdiOutputConfigs()) {
  const active = new Set<string>();
  const native = {
    initializeSender: vi.fn(({ senderName }: { senderName: string }) => {
      if (active.has(senderName)) throw new Error('duplicate native sender');
      active.add(senderName);
    }),
    destroySender: vi.fn((name?: string) => { if (name) active.delete(name); else active.clear(); }),
    sendRgbaFrame: vi.fn((_name: string, _buffer: Uint8Array, _width: number, _height: number) => {}),
    sendAudioFrame: vi.fn((_name: string, _samples: Float32Array, _rate: number, _channels: number, _count: number) => {}),
    discardSharedTexture: vi.fn(),
    sendSharedTextureFrame: vi.fn(async (_name: string) => gpuResult),
    replaySharedTextureFrame: vi.fn(async (_name: string) => gpuResult),
  };
  const service = new NdiService({ outputConfigs: configs, onOutputConfigsChanged: vi.fn(), moduleLoader: () => native });
  services.push(service);
  return { service, native, active };
}

async function sendGpuFrame(service: NdiService, name: NdiOutputName) {
  await service.receiveSharedTextureFrame(name, handle, 'BGRA', {
    captureDurationMs: 0, readbackDurationMs: 0, skippedCaptures: 0,
    framesDroppedBackpressure: 0, correctiveFrameRetries: 0,
  });
}

describe('NDI sender heartbeat', () => {
  it('replays simultaneous static outputs at their own rational rates', async () => {
    const configs = createDefaultNdiOutputConfigs();
    configs.stage.frameRate = 60;
    configs['aux-1'].frameRate = 120;
    const { service, native } = createService(configs);
    const names = ['audience', 'stage', 'aux-1'] as const;
    const samples = new Map(names.map((name) => [configs[name].senderName, [] as number[]]));
    native.replaySharedTextureFrame.mockImplementation(async (name) => {
      samples.get(name)!.push(performance.now());
      return gpuResult;
    });
    for (const name of names) {
      service.setOutputEnabled(name, true);
      await sendGpuFrame(service, name);
    }
    await vi.advanceTimersByTimeAsync(100);
    for (const values of samples.values()) values.length = 0;
    await vi.advanceTimersByTimeAsync(1_000);
    for (const [name, expected] of [['audience', 30], ['stage', 60], ['aux-1', 120]] as const) {
      const times = samples.get(configs[name].senderName)!;
      expect(times.length).toBeGreaterThanOrEqual(expected - 1);
      expect(times.length).toBeLessThanOrEqual(expected + 1);
      const interval = name === 'audience' ? 1000 * 1001 / 30000 : 1000 / expected;
      for (let index = 1; index < times.length; index++) {
        expect(times[index]! - times[index - 1]!).toBeGreaterThanOrEqual(interval / 2);
      }
    }
    service.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hands a stalled replay back to motion without replaying over fresh frames', async () => {
    const configs = createDefaultNdiOutputConfigs();
    configs.audience.frameRate = 120;
    const { service, native } = createService(configs);
    service.setOutputEnabled('audience', true);
    await sendGpuFrame(service, 'audience');
    let finishReplay!: (result: NdiGpuFrameResult) => void;
    native.replaySharedTextureFrame.mockImplementationOnce(() => new Promise((resolve) => { finishReplay = resolve; }));
    await vi.advanceTimersByTimeAsync(17);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledTimes(1);
    const fresh = sendGpuFrame(service, 'audience');
    await vi.advanceTimersByTimeAsync(80);
    expect(native.sendSharedTextureFrame).toHaveBeenCalledTimes(1);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledTimes(1);
    finishReplay(gpuResult);
    await fresh;
    for (let frame = 0; frame < 12; frame++) {
      await vi.advanceTimersByTimeAsync(8);
      await sendGpuFrame(service, 'audience');
    }
    expect(native.replaySharedTextureFrame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(16);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledTimes(2);
  });

  it('skips missed replay slots after an event-loop stall without catching up in a burst', async () => {
    const configs = createDefaultNdiOutputConfigs();
    configs.audience.frameRate = 120;
    const { service, native } = createService(configs);
    const startedAt = Date.now();
    let lag = 0;
    vi.mocked(performance.now).mockImplementation(() => Date.now() - startedAt + lag);
    service.setOutputEnabled('audience', true);
    await sendGpuFrame(service, 'audience');
    lag = 49;
    await vi.advanceTimersByTimeAsync(17);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledTimes(2);
  });

  it('passes exact rates to native senders and recreates only the changed sender', () => {
    const { service, native } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    service.setOutputEnabled('stage', true);
    expect(native.initializeSender).toHaveBeenCalledWith({
      ...configs.audience, width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT, frameRateN: 30_000, frameRateD: 1_001,
    });
    native.initializeSender.mockClear();
    native.destroySender.mockClear();
    for (const rate of [30, 60, 120] as const) {
      service.updateOutputConfig('audience', { frameRate: rate });
      expect(native.initializeSender).toHaveBeenLastCalledWith({
        ...configs.audience, width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT, frameRateN: rate, frameRateD: 1,
      });
      expect(native.destroySender).toHaveBeenLastCalledWith(configs.audience.senderName);
    }
    expect(native.initializeSender).toHaveBeenCalledTimes(3);
    expect(native.destroySender).toHaveBeenCalledTimes(3);
    service.updateOutputConfig('audience', { frameRate: 29.97 });
    expect(native.initializeSender).toHaveBeenLastCalledWith(expect.objectContaining({ frameRateN: 30_000, frameRateD: 1_001 }));
  });

  it.each([
    ['audience', 'stage'],
    ['stage', 'audience'],
  ] as const)('continues GPU replay for %s’s peer after disabling %s', async (first, second) => {
    const { service, native, active } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled(first, true);
    await sendGpuFrame(service, first);
    service.setOutputEnabled(second, true);
    await sendGpuFrame(service, second);

    await vi.advanceTimersByTimeAsync(120);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(configs[first].senderName);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(configs[second].senderName);
    native.replaySharedTextureFrame.mockClear();
    native.destroySender.mockClear();
    native.initializeSender.mockClear();

    service.setOutputEnabled(second, false);
    expect(native.destroySender).toHaveBeenCalledExactlyOnceWith(configs[second].senderName);
    expect(native.initializeSender).not.toHaveBeenCalled();
    expect([...active]).toEqual([configs[first].senderName]);
    await vi.advanceTimersByTimeAsync(120);
    expect(native.replaySharedTextureFrame).toHaveBeenCalled();
    expect(native.replaySharedTextureFrame.mock.calls.every(([name]) => name === configs[first].senderName)).toBe(true);
    expect(service.getDiagnostics().senders[first]?.performance.framesReplayed).toBeGreaterThan(0);

    service.setOutputEnabled(first, false);
    expect(active.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    native.replaySharedTextureFrame.mockClear();
    await vi.advanceTimersByTimeAsync(200);
    expect(native.replaySharedTextureFrame).not.toHaveBeenCalled();
  });

  it('continues other senders when native replay throws or rejects', async () => {
    const { service, native } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    service.setOutputEnabled('stage', true);
    await sendGpuFrame(service, 'audience');
    await sendGpuFrame(service, 'stage');
    native.replaySharedTextureFrame.mockImplementationOnce(() => { throw new Error('sync failure'); });
    native.replaySharedTextureFrame.mockImplementationOnce(async () => { throw new Error('async failure'); });
    await vi.advanceTimersByTimeAsync(160);
    expect(native.replaySharedTextureFrame.mock.calls.length).toBeGreaterThan(2);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(configs.audience.senderName);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(configs.stage.senderName);
    expect(service.getDiagnostics().senders.audience?.performance.frameDrops.nativeSendFailed).toBe(1);
    expect(service.getDiagnostics().senders.stage?.performance.frameDrops.nativeSendFailed).toBe(1);
    expect(service.getDiagnostics().senders.stage?.performance.framesReplayed).toBeGreaterThan(0);
  });

  it('keeps another sender live during a targeted asynchronous blackout', async () => {
    const { service, native } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    service.setOutputEnabled('stage', true);
    await sendGpuFrame(service, 'audience');
    await sendGpuFrame(service, 'stage');
    const blackout = service.flushBlackoutAndDestroyAsync('audience', { frameCount: 3, intervalMs: 100 });
    await vi.advanceTimersByTimeAsync(220);
    await blackout;
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(configs.stage.senderName);
    expect(native.replaySharedTextureFrame).not.toHaveBeenCalledWith(configs.audience.senderName);
    expect(native.destroySender).toHaveBeenCalledExactlyOnceWith(configs.audience.senderName);
    service.setOutputEnabled('audience', false);
    await vi.advanceTimersByTimeAsync(100);
    expect(service.getDiagnostics().senders.stage?.performance.framesReplayed).toBeGreaterThan(0);
  });

  it('continues replay after a blackout send fails or a missing sender is targeted', async () => {
    const { service, native } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    service.setOutputEnabled('stage', true);
    await sendGpuFrame(service, 'stage');
    native.sendRgbaFrame.mockImplementationOnce(() => { throw new Error('blackout failed'); });
    service.setOutputEnabled('audience', false);
    service.flushBlackoutAndDestroy('aux-1', { frameCount: 1 });
    await vi.advanceTimersByTimeAsync(120);
    expect(native.destroySender).toHaveBeenCalledExactlyOnceWith(configs.audience.senderName);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(configs.stage.senderName);
  });

  it('resumes a paused sender only after a fresh GPU frame', async () => {
    const { service, native } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    service.setOutputEnabled('stage', true);
    await sendGpuFrame(service, 'stage');
    let resolveFrame!: (result: NdiGpuFrameResult) => void;
    native.sendSharedTextureFrame.mockImplementationOnce(() => new Promise((resolve) => { resolveFrame = resolve; }));
    const pending = sendGpuFrame(service, 'audience');
    service.flushBlackoutAndDestroy('audience', { frameCount: 1, destroy: false });
    resolveFrame(gpuResult);
    await pending;
    await vi.advanceTimersByTimeAsync(120);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(configs.stage.senderName);
    expect(native.replaySharedTextureFrame).not.toHaveBeenCalledWith(configs.audience.senderName);
    await sendGpuFrame(service, 'audience');
    await vi.advanceTimersByTimeAsync(120);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(configs.audience.senderName);
  });

  it('drains GPU work and rejects live video and audio throughout an asynchronous blackout', async () => {
    const { service, native } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    service.setOutputEnabled('stage', true);
    await sendGpuFrame(service, 'stage');
    const events: string[] = [];
    let completeGpu!: () => void;
    native.sendSharedTextureFrame.mockImplementationOnce(async (name) => {
      await new Promise<void>((resolve) => { completeGpu = resolve; });
      events.push('gpu:' + name);
      return gpuResult;
    });
    native.sendRgbaFrame.mockImplementation((name, frame) => {
      events.push((frame[0] === 0 ? 'black:' : 'live:') + name);
    });
    const releases = vi.fn();
    service.onFrameReleased(releases);
    const first = sendGpuFrame(service, 'audience');
    const queued = sendGpuFrame(service, 'audience');
    const blackout = service.flushBlackoutAndDestroyAsync('audience', { frameCount: 3, intervalMs: 100, destroy: false });
    const frame = new Uint8Array(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4);
    frame[0] = 42;
    service.receiveFrame('audience', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    service.receiveAudioFrame('audience', new Float32Array(8), 48000, 2, 4);
    await sendGpuFrame(service, 'audience');
    expect(events).toEqual([]);
    expect(native.sendAudioFrame).not.toHaveBeenCalled();
    expect(native.sendSharedTextureFrame).toHaveBeenCalledTimes(2);

    completeGpu();
    await first;
    await queued;
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(['gpu:' + configs.audience.senderName, 'black:' + configs.audience.senderName]);
    service.receiveFrame('audience', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    service.receiveAudioFrame('audience', new Float32Array(8), 48000, 2, 4);
    await sendGpuFrame(service, 'audience');
    service.receiveFrame('stage', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    await vi.advanceTimersByTimeAsync(200);
    await blackout;
    // The unaffected sender continues replaying its cached frame during blackout.
    const stageLive = 'live:' + configs.stage.senderName;
    expect(events.filter((event) => event !== stageLive)).toEqual([
      'gpu:' + configs.audience.senderName, 'black:' + configs.audience.senderName,
      'black:' + configs.audience.senderName, 'black:' + configs.audience.senderName,
    ]);
    expect(events.filter((event) => event === stageLive).length).toBeGreaterThan(1);
    expect(native.sendAudioFrame).toHaveBeenCalledTimes(3);
    expect(native.sendAudioFrame.mock.calls.every(([, samples, , , count]) => samples.length === 2048 && count === 1024)).toBe(true);
    expect(native.discardSharedTexture).toHaveBeenCalledTimes(3);
    expect(releases).toHaveBeenCalledWith(expect.objectContaining({ name: 'audience', accepted: false, reason: 'senderUnavailable' }));
    service.receiveFrame('audience', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    expect(events.at(-1)).toBe('live:' + configs.audience.senderName);
  });

  it.each([false, true])('times out safely with destroy=%s when GPU work does not settle', async (destroy) => {
    const { service, native, active } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    let completeGpu!: (result: NdiGpuFrameResult) => void;
    native.sendSharedTextureFrame.mockImplementationOnce(() => new Promise((resolve) => { completeGpu = resolve; }));
    const pending = sendGpuFrame(service, 'audience');
    const blackout = service.flushBlackoutAndDestroyAsync('audience', { destroy, totalBudgetMs: 25 });
    const failure = expect(blackout).rejects.toThrow('timed out waiting for GPU sends');
    await vi.advanceTimersByTimeAsync(25);
    await failure;
    expect(native.sendRgbaFrame).not.toHaveBeenCalled();
    expect(active.has(configs.audience.senderName)).toBe(!destroy);
    completeGpu(gpuResult);
    await pending;
    await vi.advanceTimersByTimeAsync(120);
    expect(native.replaySharedTextureFrame).not.toHaveBeenCalled();
  });

  it('drains a rejected GPU job and an in-flight replay before sending black', async () => {
    const { service, native } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    service.setOutputEnabled('stage', true);
    await sendGpuFrame(service, 'stage');
    let rejectGpu!: (error: Error) => void;
    let completeReplay!: (result: NdiGpuFrameResult) => void;
    native.sendSharedTextureFrame.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectGpu = reject; }));
    native.replaySharedTextureFrame.mockImplementationOnce(() => new Promise((resolve) => { completeReplay = resolve; }));
    const pending = sendGpuFrame(service, 'audience');
    await vi.advanceTimersByTimeAsync(120);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(configs.stage.senderName);
    const blackout = service.flushBlackoutAndDestroyAsync(undefined, { frameCount: 1, destroy: false });
    rejectGpu(new Error('native GPU failure'));
    await pending;
    expect(native.sendRgbaFrame).not.toHaveBeenCalled();
    completeReplay(gpuResult);
    await blackout;
    expect(native.sendRgbaFrame).toHaveBeenCalledTimes(2);
    expect(service.getDiagnostics().senders.audience?.performance.frameDrops.nativeSendFailed).toBe(1);
  });

  it('destroys the sender after blackout despite a config change', async () => {
    const { service, native, active } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    const frame = new Uint8Array(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4);
    frame[0] = 42;
    service.receiveFrame('audience', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    const blackout = service.flushBlackoutAndDestroyAsync('audience', { frameCount: 3, intervalMs: 100 });
    service.updateOutputConfig('audience', { withAlpha: true });
    expect(native.destroySender).not.toHaveBeenCalled();
    expect(native.initializeSender).toHaveBeenCalledTimes(1);
    native.sendRgbaFrame.mockClear();
    service.receiveFrame('audience', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    await sendGpuFrame(service, 'audience');
    expect(native.sendRgbaFrame).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(220);
    await blackout;
    expect(active.has(configs.audience.senderName)).toBe(false);
    expect(service.getOutputState().audience).toBe(false);
    expect(native.destroySender).toHaveBeenCalledExactlyOnceWith(configs.audience.senderName);
    service.updateOutputConfig('audience', { senderName: 'Updated' });
    service.receiveFrame('audience', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    await vi.advanceTimersByTimeAsync(120);
    expect(active.size).toBe(0);
    service.setOutputEnabled('audience', true);
    service.receiveFrame('audience', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    expect(active.has('Updated')).toBe(true);
    expect(native.sendRgbaFrame.mock.calls.some(([name, buffer]) => name === 'Updated' && buffer === frame)).toBe(true);
  });

  it('preserves a subsequent explicit enable after a destroying blackout', async () => {
    const { service, native, active } = createService();
    service.setOutputEnabled('audience', true);
    const blackout = service.flushBlackoutAndDestroyAsync('audience', { frameCount: 3, intervalMs: 100 });
    service.updateOutputConfig('audience', { senderName: 'Updated', withAlpha: true });
    service.setOutputEnabled('audience', true);
    await sendGpuFrame(service, 'audience');
    expect(native.sendSharedTextureFrame).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(220);
    await blackout;
    expect(service.getOutputState().audience).toBe(true);
    expect([...active]).toEqual(['Updated']);
    await sendGpuFrame(service, 'audience');
    expect(native.sendSharedTextureFrame).toHaveBeenCalledWith('Updated', expect.anything(), NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT, 'BGRA');
  });

  it('applies deferred configuration after a non-destroying blackout', async () => {
    const { service, native, active } = createService();
    service.setOutputEnabled('audience', true);
    const frame = new Uint8Array(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4);
    frame[0] = 42;
    service.receiveFrame('audience', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    const blackout = service.flushBlackoutAndDestroyAsync('audience', { frameCount: 3, intervalMs: 100, destroy: false });
    service.updateOutputConfig('audience', { senderName: 'Updated', withAlpha: true });
    expect(native.destroySender).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(220);
    await blackout;
    expect(service.getOutputState().audience).toBe(true);
    expect([...active]).toEqual(['Updated']);
    native.sendRgbaFrame.mockClear();
    await vi.advanceTimersByTimeAsync(120);
    expect(native.sendRgbaFrame).not.toHaveBeenCalled();
    service.receiveFrame('audience', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    expect(native.sendRgbaFrame.mock.calls.some(([name, buffer]) => name === 'Updated' && buffer === frame)).toBe(true);
  });

  it('reserves the native name of a sender during blackout', async () => {
    const configs = createDefaultNdiOutputConfigs();
    configs.audience.senderName = 'Foo';
    configs.stage.senderName = 'Bar';
    const { service, active } = createService(configs);
    service.setOutputEnabled('audience', true);
    service.setOutputEnabled('stage', true);
    const blackout = service.flushBlackoutAndDestroyAsync('audience', { frameCount: 2, intervalMs: 100 });
    service.updateOutputConfig('audience', { senderName: 'Baz' });
    service.updateOutputConfig('stage', { senderName: 'Foo' });
    expect([...active].sort()).toEqual(['Foo', 'Foo (Stage)']);
    expect(service.getDiagnostics().senders.stage?.senderName).toBe('Foo (Stage)');
    await vi.advanceTimersByTimeAsync(120);
    await blackout;
    expect([...active]).toEqual(['Foo (Stage)']);
    expect(service.getOutputState().audience).toBe(false);
    expect(service.getOutputState().stage).toBe(true);
  });

  it.each([
    ['audience', 'stage', 'Foo (Stage)'],
    ['stage', 'audience', 'Foo (Audience)'],
  ] as const)('keeps %s’s advertised name when %s is enabled or disabled', async (first, second, secondName) => {
    const configs = createDefaultNdiOutputConfigs();
    configs.audience.senderName = 'Foo';
    configs.stage.senderName = 'Foo';
    const { service, native, active } = createService(configs);
    service.setOutputEnabled(first, true);
    await sendGpuFrame(service, first);
    native.destroySender.mockClear();
    service.setOutputEnabled(second, true);
    expect(native.destroySender).not.toHaveBeenCalled();
    expect(service.getDiagnostics().senders[first]?.senderName).toBe('Foo');
    expect(service.getDiagnostics().senders[second]?.senderName).toBe(secondName);
    await sendGpuFrame(service, second);
    await vi.advanceTimersByTimeAsync(120);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith('Foo');
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(secondName);
    service.setOutputEnabled(first, false);
    expect(native.destroySender).toHaveBeenCalledExactlyOnceWith('Foo');
    expect([...active]).toEqual([secondName]);
    expect(service.getDiagnostics().senders[second]?.senderName).toBe(secondName);
    native.replaySharedTextureFrame.mockClear();
    await vi.advanceTimersByTimeAsync(120);
    expect(native.replaySharedTextureFrame).toHaveBeenCalledWith(secondName);
    service.updateOutputConfig(second, { withAlpha: true });
    expect([...active]).toEqual([secondName]);
    service.updateOutputConfig(second, { senderName: 'Renamed' });
    expect([...active]).toEqual(['Renamed']);
    expect(service.getDiagnostics().senders[second]?.senderName).toBe('Renamed');
  });

  it('cancels the GPU drain when the service is destroyed', async () => {
    const { service, native } = createService();
    service.setOutputEnabled('audience', true);
    let completeGpu!: (result: NdiGpuFrameResult) => void;
    native.sendSharedTextureFrame.mockImplementationOnce(() => new Promise((resolve) => { completeGpu = resolve; }));
    const pending = sendGpuFrame(service, 'audience');
    const blackout = service.flushBlackoutAndDestroyAsync('audience', { totalBudgetMs: 1000 });
    service.destroy();
    await blackout;
    expect(vi.getTimerCount()).toBe(0);
    completeGpu(gpuResult);
    await pending;
  });

  it('keeps a CPU frame available when another sender is disabled', async () => {
    const { service, native } = createService();
    const configs = service.getOutputConfigs();
    service.setOutputEnabled('audience', true);
    service.setOutputEnabled('stage', true);
    const frame = new Uint8Array(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4);
    frame[0] = 42;
    service.receiveFrame('stage', frame, NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT);
    service.setOutputEnabled('audience', false);
    native.sendRgbaFrame.mockClear();
    await vi.advanceTimersByTimeAsync(120);
    expect(native.sendRgbaFrame.mock.calls.some(([name, buffer, width, height]) =>
      name === configs.stage.senderName && buffer === frame && width === NDI_OUTPUT_WIDTH && height === NDI_OUTPUT_HEIGHT,
    )).toBe(true);
    expect(service.getDiagnostics().senders.stage?.performance.framesReplayed).toBeGreaterThan(0);
  });

  it('allocates distinct native names even when a literal name matches a generated suffix', async () => {
    const configs = createDefaultNdiOutputConfigs();
    configs.audience.senderName = 'Foo';
    configs.stage.senderName = 'Foo';
    configs['aux-1'].senderName = 'Foo (Stage)';
    configs['aux-2'].senderName = 'Foo (Stage) (2)';
    const { service, native, active } = createService(configs);
    for (const name of NDI_OUTPUT_ORDER) service.setOutputEnabled(name, true);
    const names = NDI_OUTPUT_ORDER.map((name) => service.getDiagnostics().senders[name]?.senderName);
    expect(names).toEqual(['Foo', 'Foo (Stage)', 'Foo (Stage) (Output 3)', 'Foo (Stage) (2)']);
    expect(active.size).toBe(4);
    for (const name of NDI_OUTPUT_ORDER) await sendGpuFrame(service, name);
    await vi.advanceTimersByTimeAsync(120);
    expect(new Set(native.replaySharedTextureFrame.mock.calls.map(([name]) => name))).toEqual(new Set(names));
  });
});
