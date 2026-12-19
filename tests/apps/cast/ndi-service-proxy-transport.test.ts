import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultNdiOutputConfigs } from '@lumacast/protocol';
import { NdiServiceProxy } from '../../../apps/cast/main/ndi/ndi-service-proxy';

class Port { close = vi.fn(); }
class Channel { port1 = new Port(); port2 = new Port(); }
class Child extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  postMessage = vi.fn();
  kill = vi.fn();
}
const state = vi.hoisted(() => ({ children: [] as Child[], channels: [] as Channel[], fork: vi.fn() }));
vi.mock('electron', () => ({
  utilityProcess: { fork: state.fork },
  MessageChannelMain: class { constructor() { const channel = new Channel(); state.channels.push(channel); return channel; } },
}));
const requireNative = createRequire(import.meta.url);
const nativePath = requireNative.resolve('@lumacast/ndi-native');
const previousNative = requireNative.cache[nativePath];
const discardSharedTexture = vi.fn();
requireNative.cache[nativePath] = { id: nativePath, filename: nativePath, loaded: true, exports: { discardSharedTexture } } as NodeModule;
afterAll(() => {
  if (previousNative) requireNative.cache[nativePath] = previousNative;
  else delete requireNative.cache[nativePath];
});
function createProxy() {
  const onOutputConfigsChanged = vi.fn();
  const proxy = new NdiServiceProxy({ outputConfigs: createDefaultNdiOutputConfigs(), onOutputConfigsChanged, hostModulePath: '/ndi-host.js' });
  return { proxy, onOutputConfigsChanged, child: state.children[0] as Child };
}
const telemetry = { attemptId: 'r1:1', captureDurationMs: 1, readbackDurationMs: 0, skippedCaptures: 0, framesDroppedBackpressure: 0, correctiveFrameRetries: 0 };
const handle = { platform: 'darwin', surfaceId: 5 } as const;
function announceReady(proxy: NdiServiceProxy, child: Child) {
  child.emit('message', { type: 'ready', outputState: proxy.getOutputState(), diagnostics: proxy.getDiagnostics(), gpuTransport: { supported: true, pid: 44, receiverEndpoint: 'endpoint' } });
}
beforeEach(() => {
  vi.useFakeTimers();
  state.children.length = 0; state.channels.length = 0;
  state.fork.mockReset().mockImplementation(() => { const child = new Child(); state.children.push(child); return child; });
  discardSharedTexture.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('NDI proxy GPU transport', () => {
  it('routes GPU results, rejections and releases, and kills an unresponsive reader before rejecting', async () => {
    const { proxy, child } = createProxy();
    expect(() => proxy.submitGpuFrame('audience', handle, 'bgra', telemetry)).toThrow('unavailable');
    announceReady(proxy, child);
    const releaseListener = vi.fn();
    const unsubscribe = proxy.onFrameReleased(releaseListener);
    const sent = proxy.submitGpuFrame('audience', handle, 'bgra', telemetry);
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'gpuFrame', name: 'audience', handle, format: 'bgra', telemetry: expect.objectContaining({ attemptId: 'r1:1', proxyForwardedAtMs: expect.any(Number) }) });
    const release = { name: 'audience', attemptId: 'r1:1', accepted: true, reason: 'sent', gpuFrameResult: { conversionDurationMs: 2, sendDurationMs: 3, frameBytes: 4 } };
    child.emit('message', { type: 'frameReleased', release });
    await expect(sent).resolves.toEqual(release.gpuFrameResult);
    expect(releaseListener).toHaveBeenCalledWith(release);
    unsubscribe();
    const rejected = proxy.submitGpuFrame('stage', handle, 'rgba', { ...telemetry, attemptId: 'r1:2' });
    const rejection = expect(rejected).rejects.toThrow('NDI GPU frame rejected: outputDisabled');
    child.emit('message', { type: 'frameReleased', release: { name: 'stage', attemptId: 'r1:2', accepted: false, reason: 'outputDisabled' } });
    await rejection;
    expect(releaseListener).toHaveBeenCalledOnce();
    const untracked = { name: 'audience', accepted: false, reason: 'invalidPayload' };
    const remove = proxy.onFrameReleased(releaseListener);
    child.emit('message', { type: 'frameReleased', release: untracked });
    expect(releaseListener).toHaveBeenLastCalledWith(untracked);
    remove();
    const stuck = proxy.submitGpuFrame('audience', handle, 'bgra', { ...telemetry, attemptId: 'r1:3' });
    const exited = expect(stuck).rejects.toThrow('host exited');
    vi.advanceTimersByTime(5000);
    expect(child.kill).toHaveBeenCalledOnce();
    child.emit('exit', 1);
    await exited;
    proxy.destroy();
  });

  it('discards a native handle on dispatch failure and rejects incomplete GPU requests', async () => {
    const { proxy, child } = createProxy();
    announceReady(proxy, child);
    expect(() => proxy.submitGpuFrame('audience', handle, 'bgra', { ...telemetry, attemptId: undefined })).toThrow('unavailable');
    child.postMessage.mockImplementationOnce(() => { throw new Error('closed'); });
    await expect(proxy.submitGpuFrame('audience', handle, 'bgra', telemetry)).rejects.toThrow('closed');
    expect(discardSharedTexture).toHaveBeenCalledWith(handle);
    expect(vi.getTimerCount()).toBe(0);
    proxy.reportGpuSourceError('x'.repeat(1100));
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'gpuSourceError', message: 'x'.repeat(1024) });
    proxy.destroy();
    expect(() => proxy.submitGpuFrame('audience', handle, 'bgra', telemetry)).toThrow('unavailable');
  });

  it('transfers dedicated ports and closes both ends when attachment fails', () => {
    const { proxy, child } = createProxy();
    const frame = proxy.createFrameTransport('audience');
    const audio = proxy.createAudioTransport('stage');
    expect(frame).toBe(state.channels[0].port1);
    expect(audio).toBe(state.channels[1].port1);
    expect(child.postMessage).toHaveBeenCalledWith({ type: 'attachFramePort', name: 'audience' }, [state.channels[0].port2]);
    expect(child.postMessage).toHaveBeenCalledWith({ type: 'attachAudioPort', name: 'stage' }, [state.channels[1].port2]);
    child.postMessage.mockImplementation(() => { throw new Error('closed'); });
    expect(proxy.createFrameTransport('stage')).toBeNull();
    expect(proxy.createAudioTransport('audience')).toBeNull();
    for (const channel of state.channels.slice(2)) {
      expect(channel.port1.close).toHaveBeenCalledOnce();
      expect(channel.port2.close).toHaveBeenCalledOnce();
    }
    child.postMessage.mockReset();
    proxy.destroy();
    expect(proxy.createFrameTransport('stage')).toBeNull();
    expect(proxy.createAudioTransport('stage')).toBeNull();
  });
});

describe('NDI proxy lifecycle and messages', () => {
  it('forwards frame and audio data, copies audio views, and preserves admitted config', () => {
    const { proxy, child, onOutputConfigsChanged } = createProxy();
    child.stdout.emit('data', Buffer.from('hello\n'));
    child.stderr.emit('data', Buffer.from('warning'));
    expect(console.log).toHaveBeenCalledWith('[ndi-host] hello');
    expect(console.error).toHaveBeenCalledWith('[ndi-host] warning');
    const pixels = new Uint8Array([1, 2, 3, 4]);
    proxy.receiveFrame('audience', pixels, 1, 1, telemetry);
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'frame', name: 'audience', buffer: pixels.buffer, width: 1, height: 1, telemetry: expect.objectContaining({ proxyForwardedAtMs: expect.any(Number) }) });
    proxy.receiveFrame('stage', pixels, 1, 1);
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'frame', name: 'stage', buffer: pixels.buffer, width: 1, height: 1, telemetry: undefined });
    const backing = new Float32Array([99, 0.5, -0.5, 99]);
    proxy.receiveAudioFrame('stage', backing.subarray(1, 3), 48000, 2, 1);
    const command = child.postMessage.mock.calls.at(-1)![0];
    expect(command).toMatchObject({ type: 'audio', name: 'stage', sampleRate: 48000, channels: 2, samplesPerChannel: 1 });
    expect([...new Float32Array(command.buffer)]).toEqual([0.5, -0.5]);
    expect(command.buffer).not.toBe(backing.buffer);

    proxy.updateOutputConfig('stage', { senderName: 'Newest' });
    const acknowledged = createDefaultNdiOutputConfigs();
    child.emit('message', { type: 'outputConfigsChanged', outputConfigs: acknowledged });
    expect(onOutputConfigsChanged).toHaveBeenCalledWith(acknowledged);
    expect(proxy.getOutputConfigs().stage.senderName).toBe('Newest');
    child.postMessage.mockImplementationOnce(() => { throw new Error('closed'); });
    expect(() => proxy.updateOutputConfig('stage', { senderName: 'Rejected' })).toThrow('closed');
    expect(proxy.getOutputConfigs().stage.senderName).toBe('Newest');
    proxy.destroy();
    const count = child.postMessage.mock.calls.length;
    proxy.receiveFrame('stage', pixels, 1, 1);
    proxy.receiveAudioFrame('stage', backing, 48000, 1, 4);
    expect(child.postMessage).toHaveBeenCalledTimes(count);
  });

  it('honors blackout target and non-destroy options, then waits for teardown acknowledgement', () => {
    const { proxy, child } = createProxy();
    const stateListener = vi.fn(), diagnosticsListener = vi.fn();
    const removeState = proxy.onOutputStateChanged(stateListener);
    const removeDiagnostics = proxy.onDiagnosticsChanged(diagnosticsListener);
    proxy.setOutputEnabled('audience', true); proxy.setOutputEnabled('stage', true);
    proxy.flushBlackoutAndDestroy('stage', { destroy: false });
    expect(proxy.getOutputState()).toMatchObject({ audience: true, stage: true });
    proxy.flushBlackoutAndDestroy('stage');
    expect(proxy.getOutputState()).toMatchObject({ audience: true, stage: false });
    proxy.flushBlackoutAndDestroy();
    expect(Object.values(proxy.getOutputState())).not.toContain(true);
    removeState(); removeDiagnostics();
    child.emit('message', { type: 'ready', diagnostics: proxy.getDiagnostics() });
    expect(stateListener).not.toHaveBeenCalled();
    expect(diagnosticsListener).not.toHaveBeenCalled();
    proxy.destroy(); proxy.destroy();
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'destroy' });
    expect(child.kill).not.toHaveBeenCalled();
    child.emit('message', { type: 'teardownComplete' });
    expect(child.kill).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(2000);
    expect(child.kill).toHaveBeenCalledOnce();
    expect(() => proxy.updateOutputConfig('stage', {})).toThrow('unavailable');
  });

  it('continues teardown after dispatch and kill failures and ignores late messages', () => {
    const { proxy, child } = createProxy();
    child.postMessage.mockImplementation(() => { throw new Error('closed'); });
    child.kill.mockImplementation(() => { throw new Error('already dead'); });
    proxy.flushBlackoutAndDestroy();
    proxy.destroy();
    vi.advanceTimersByTime(1000);
    expect(child.kill).toHaveBeenCalledOnce();
    child.emit('message', { type: 'outputConfigsChanged', outputConfigs: {} });
    child.emit('message', { type: 'teardownComplete' });
    expect(child.kill).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalledWith('[NdiServiceProxy] Error killing host:', expect.any(Error));
  });

  it('retries failed forks within the crash budget and reports initial fork failures', () => {
    state.fork.mockImplementationOnce(() => { throw new Error('fork denied'); });
    expect(() => createProxy()).toThrow('fork denied');
    const { proxy, child } = createProxy();
    state.fork.mockImplementationOnce(() => { throw new Error('fork denied'); });
    child.emit('exit', 1);
    vi.advanceTimersByTime(500);
    expect(proxy.getDiagnostics()).toMatchObject({ hostRestarting: true, hostGeneration: 2 });
    vi.advanceTimersByTime(500);
    expect(state.children).toHaveLength(2);
    proxy.destroy();
  });

  it('restores the sender name hint when a disable dispatch fails', () => {
    const { proxy, child } = createProxy();
    proxy.setOutputEnabled('stage', true);
    const hint = { requestedName: proxy.getOutputConfigs().stage.senderName.trim(), senderName: 'Reserved stage' };
    child.emit('message', { type: 'diagnosticsChanged', diagnostics: proxy.getDiagnostics(), senderNameHints: { stage: hint } });
    child.postMessage.mockImplementationOnce(() => { throw new Error('dispatch failed'); });
    expect(() => proxy.setOutputEnabled('stage', false)).toThrow('dispatch failed');
    expect(proxy.getOutputState().stage).toBe(true);
    child.emit('exit', 1);
    vi.advanceTimersByTime(500);
    expect(state.children[1].postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'init', senderNameHints: { stage: hint },
    }));
    proxy.destroy();
  });
});
