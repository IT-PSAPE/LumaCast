import { EventEmitter } from 'node:events';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultNdiOutputConfigs, NDI_AUDIO_TRANSPORT_VERSION, NDI_FRAME_TRANSPORT_VERSION,
  NDI_OUTPUT_HEIGHT, NDI_OUTPUT_WIDTH,
} from '@lumacast/protocol';

class HostPort extends EventEmitter {
  postMessage = vi.fn();
  close = vi.fn();
  start = vi.fn();
  receive(data: unknown) { this.emit('message', { data }); }
}

class FakeNdiService {
  static instances: FakeNdiService[] = [];
  release!: (release: unknown) => void;
  stateChanged!: (state: unknown) => void;
  diagnosticsChanged!: (diagnostics: unknown) => void;
  getGpuTransport = vi.fn(() => ({ supported: true, pid: 42, receiverEndpoint: 'endpoint' }));
  getOutputState = vi.fn(() => ({ audience: false, stage: false }));
  getOutputConfigs = vi.fn(() => createDefaultNdiOutputConfigs());
  getDiagnostics = vi.fn(() => ({ status: 'ready' }));
  getSenderNameHints = vi.fn(() => ({}));
  onOutputStateChanged = vi.fn((callback: (state: unknown) => void) => { this.stateChanged = callback; });
  onDiagnosticsChanged = vi.fn((callback: (diagnostics: unknown) => void) => { this.diagnosticsChanged = callback; });
  onFrameReleased = vi.fn((callback: (release: unknown) => void) => { this.release = callback; });
  setOutputEnabled = vi.fn();
  updateOutputConfig = vi.fn();
  reportGpuSourceError = vi.fn();
  receiveSharedTextureFrame = vi.fn();
  receiveFrame = vi.fn();
  receiveAudioFrame = vi.fn();
  flushBlackoutAndDestroy = vi.fn();
  destroy = vi.fn();
  constructor(public options: { onOutputConfigsChanged: (configs: unknown) => void }) {
    FakeNdiService.instances.push(this);
  }
}
vi.mock('@lumacast/engine', () => ({ NdiService: FakeNdiService }));

const parent = new HostPort();
const originalParentPort = Object.getOwnPropertyDescriptor(process, 'parentPort');
const command = (data: unknown, port?: HostPort) => parent.emit('message', { data, ports: port ? [port] : [] });
const frameHandshake = { type: 'handshake', version: NDI_FRAME_TRANSPORT_VERSION, name: 'audience' };
const audioHandshake = { type: 'handshake', version: NDI_AUDIO_TRANSPORT_VERSION, name: 'stage' };
function init() {
  command({ type: 'init', outputConfigs: createDefaultNdiOutputConfigs() });
  return FakeNdiService.instances.at(-1)!;
}
function attach(type: 'Frame' | 'Audio', name: 'audience' | 'stage') {
  const port = new HostPort();
  command({ type: 'attach' + type + 'Port', name }, port);
  return port;
}

beforeAll(async () => {
  Object.defineProperty(process, 'parentPort', { configurable: true, value: parent });
  await import('../../../apps/cast/main/ndi/ndi-host');
});
beforeEach(() => { vi.useFakeTimers(); parent.postMessage.mockClear(); });
afterEach(() => {
  command({ type: 'destroy' });
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => {
  if (originalParentPort) Object.defineProperty(process, 'parentPort', originalParentPort);
  else Reflect.deleteProperty(process, 'parentPort');
});

describe('NDI utility host', () => {
  it('ignores commands before initialization', () => {
    command({ type: 'updateOutputConfig', name: 'stage', config: {} });
    command({ type: 'frame', name: 'stage', buffer: new ArrayBuffer(4), width: 1, height: 1 });
    command({ type: 'audio', name: 'stage', buffer: new ArrayBuffer(4), sampleRate: 48000, channels: 1, samplesPerChannel: 1 });
    command({ type: 'attachFramePort', name: 'audience' });
    command({ type: 'attachAudioPort', name: 'stage' });
    command({ type: 'flushBlackout' });
    expect(parent.postMessage).not.toHaveBeenCalled();
  });

  it('initializes once, publishes state and forwards control and fallback data', () => {
    command({ type: 'setOutputEnabled', name: 'audience', enabled: true });
    const service = init();
    const count = FakeNdiService.instances.length;
    init();
    expect(FakeNdiService.instances).toHaveLength(count);
    expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'ready', gpuTransport: { supported: true, pid: 42, receiverEndpoint: 'endpoint' },
    }));
    service.stateChanged({ audience: true });
    service.diagnosticsChanged({ status: 'live' });
    service.options.onOutputConfigsChanged({ audience: 'config' });
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'outputStateChanged', outputState: { audience: true } });
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'diagnosticsChanged', diagnostics: { status: 'live' }, senderNameHints: {} });
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'outputConfigsChanged', outputConfigs: { audience: 'config' } });
    command({ type: 'setOutputEnabled', name: 'stage', enabled: true });
    command({ type: 'updateOutputConfig', name: 'stage', config: { senderName: 'Stage' } });
    command({ type: 'gpuSourceError', message: 'capture failed' });
    command({ type: 'gpuFrame', name: 'stage', handle: 'handle', format: 'bgra', telemetry: { attemptId: 'a' } });
    command({ type: 'frame', name: 'audience', buffer: new ArrayBuffer(4), width: 1, height: 1 });
    command({ type: 'frame', name: 'stage', buffer: new ArrayBuffer(4), width: 1, height: 1, telemetry: { attemptId: 'b' } });
    command({ type: 'audio', name: 'stage', buffer: new Float32Array([0.25]).buffer, sampleRate: 48000, channels: 1, samplesPerChannel: 1 });
    command({ type: 'flushBlackout', options: { target: 'stage', totalBudgetMs: 500 } });
    expect(service.setOutputEnabled).toHaveBeenCalledWith('stage', true);
    expect(service.updateOutputConfig).toHaveBeenCalledWith('stage', { senderName: 'Stage' });
    expect(service.reportGpuSourceError).toHaveBeenCalledWith('capture failed');
    expect(service.receiveSharedTextureFrame).toHaveBeenCalledWith('stage', 'handle', 'bgra', expect.objectContaining({ attemptId: 'a', hostReceivedAtMs: expect.any(Number) }));
    expect(service.receiveFrame).toHaveBeenNthCalledWith(1, 'audience', new Uint8Array(4), 1, 1, undefined);
    expect(service.receiveFrame).toHaveBeenNthCalledWith(2, 'stage', new Uint8Array(4), 1, 1, expect.objectContaining({ attemptId: 'b', hostReceivedAtMs: expect.any(Number) }));
    expect(service.receiveAudioFrame).toHaveBeenCalledWith('stage', new Float32Array([0.25]), 48000, 1, 1);
    expect(service.flushBlackoutAndDestroy).toHaveBeenCalledWith('stage', { totalBudgetMs: 500 });
    command({ type: 'destroy' });
    expect(service.destroy).toHaveBeenCalledOnce();
    expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'teardownComplete' });
  });

  it('handshakes frame and audio ports, routes releases to the right peer and closes replacements', () => {
    const service = init();
    const framePort = attach('Frame', 'audience');
    const audioPort = attach('Audio', 'stage');
    framePort.receive(frameHandshake); audioPort.receive(audioHandshake);
    expect(framePort.postMessage).toHaveBeenCalledWith({ type: 'ready', version: NDI_FRAME_TRANSPORT_VERSION, name: 'audience' });
    expect(audioPort.postMessage).toHaveBeenCalledWith({ type: 'ready', version: NDI_AUDIO_TRANSPORT_VERSION, name: 'stage' });
    const pixels = new ArrayBuffer(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4);
    framePort.receive({
      type: 'frame', name: 'audience', attemptId: 'a:1', buffer: pixels, width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT,
      telemetry: { attemptId: 'spoofed', captureDurationMs: 1, readbackDurationMs: 0, skippedCaptures: 0, framesDroppedBackpressure: 0, correctiveFrameRetries: 0, hostReceivedAtMs: 1 },
    });
    const [name, bytes, width, height, telemetry] = service.receiveFrame.mock.calls[0]!;
    expect([name, width, height]).toEqual(['audience', NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT]);
    expect(bytes.buffer).toBe(pixels);
    expect(telemetry).toMatchObject({ attemptId: 'a:1', captureDurationMs: 1, hostReceivedAtMs: expect.any(Number) });
    expect(telemetry.hostReceivedAtMs).not.toBe(1);
    const release = { name: 'audience', attemptId: 'a:1', accepted: true, reason: 'sent', releasedAtMs: Date.now() };
    service.release(release);
    expect(framePort.postMessage).toHaveBeenLastCalledWith({ type: 'released', release });
    service.release({ ...release, attemptId: 'untracked' });
    expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'frameReleased', release: { ...release, attemptId: 'untracked' } });
    audioPort.receive({ type: 'audio', name: 'stage', buffer: new Float32Array([0.5, -0.5]).buffer, sampleRate: 48000, channels: 2, samplesPerChannel: 1 });
    expect(service.receiveAudioFrame).toHaveBeenCalledWith('stage', new Float32Array([0.5, -0.5]), 48000, 2, 1);
    const replacement = attach('Frame', 'audience');
    expect(framePort.close).toHaveBeenCalledOnce();
    replacement.receive(frameHandshake);
    replacement.receive({ type: 'close' });
    expect(replacement.close).toHaveBeenCalledOnce();
    audioPort.emit('close');
    command({ type: 'destroy' });
    expect(audioPort.close).not.toHaveBeenCalled();
  });

  it('falls back on invalid, missing and timed-out handshakes and invalid audio', () => {
    const absent = attach('Frame', 'audience');
    absent.receive(frameHandshake);
    expect(absent.postMessage).toHaveBeenCalledWith({ type: 'fallback', name: 'audience', reason: 'hostUnavailable' });
    init();
    const invalid = attach('Frame', 'audience');
    invalid.receive({ ...frameHandshake, name: 'stage' });
    expect(invalid.postMessage).toHaveBeenCalledWith({ type: 'fallback', name: 'audience', reason: 'invalidHandshake' });
    const timeout = attach('Audio', 'stage');
    vi.advanceTimersByTime(500);
    expect(timeout.postMessage).toHaveBeenCalledWith({ type: 'fallback', name: 'stage', reason: 'invalidHandshake' });
    const audio = attach('Audio', 'stage');
    audio.receive(audioHandshake); audio.receive({ type: 'audio', name: 'stage', buffer: new ArrayBuffer(1) });
    expect(audio.postMessage).toHaveBeenLastCalledWith({ type: 'fallback', name: 'stage', reason: 'invalidPayload' });
    expect(audio.close).toHaveBeenCalledOnce();
  });

  it('returns invalid or failed frame releases and drops failed audio submissions', () => {
    const service = init();
    const frame = attach('Frame', 'audience');
    frame.receive(frameHandshake);
    frame.receive({ type: 'frame', attemptId: 'bad id' });
    expect(frame.postMessage).toHaveBeenLastCalledWith({ type: 'released', release: expect.objectContaining({ accepted: false, reason: 'invalidPayload' }) });
    service.receiveFrame.mockImplementationOnce((_name, _bytes, _w, _h, telemetry) => {
      service.release({ name: 'audience', attemptId: telemetry.attemptId, accepted: false, reason: 'invalidPayload' });
    });
    frame.receive({ type: 'frame', attemptId: 'invalid:1' });
    expect(frame.postMessage).toHaveBeenLastCalledWith({ type: 'released', release: expect.objectContaining({ attemptId: 'invalid:1', reason: 'invalidPayload' }) });
    const valid = { type: 'frame', name: 'audience', attemptId: 'valid:1', buffer: new ArrayBuffer(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4), width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT };
    service.receiveFrame.mockImplementationOnce(() => { throw new Error('native failure'); });
    frame.receive(valid);
    expect(frame.postMessage).toHaveBeenLastCalledWith({ type: 'released', release: expect.objectContaining({ attemptId: 'valid:1', reason: 'nativeSendFailed' }) });
    const audio = attach('Audio', 'stage');
    audio.receive(audioHandshake);
    service.receiveAudioFrame.mockImplementationOnce(() => { throw new Error('native failure'); });
    audio.receive({ type: 'audio', name: 'stage', buffer: new ArrayBuffer(4), sampleRate: 48000, channels: 1, samplesPerChannel: 1 });
    expect(audio.postMessage).toHaveBeenLastCalledWith({ type: 'fallback', name: 'stage', reason: 'invalidPayload' });
  });

  it('closes ports if the peer fails during handshake or release', () => {
    const service = init();
    const handshakeFailure = attach('Audio', 'stage');
    handshakeFailure.postMessage.mockImplementation(() => { throw new Error('closed'); });
    handshakeFailure.receive(audioHandshake);
    expect(handshakeFailure.close).toHaveBeenCalledOnce();
    const frame = attach('Frame', 'audience');
    frame.receive(frameHandshake);
    frame.receive({ type: 'frame', name: 'audience', attemptId: 'pending', buffer: new ArrayBuffer(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4), width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT });
    frame.postMessage.mockImplementation(() => { throw new Error('closed'); });
    service.release({ name: 'audience', attemptId: 'pending', accepted: true, reason: 'sent' });
    expect(frame.close).toHaveBeenCalledOnce();
    const invalid = attach('Frame', 'audience');
    invalid.receive(frameHandshake);
    invalid.postMessage.mockImplementation(() => { throw new Error('closed'); });
    invalid.receive(null);
    expect(invalid.close).toHaveBeenCalledOnce();
  });

  it('forgets pending attempts on replacement and releases failed submissions safely', () => {
    const service = init();
    const frame = attach('Frame', 'audience');
    frame.receive(frameHandshake);
    frame.receive({ type: 'frame', name: 'audience', attemptId: 'old', buffer: new ArrayBuffer(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4), width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT });
    const replacement = attach('Frame', 'audience');
    replacement.receive(frameHandshake);
    const release = { name: 'audience', attemptId: 'old', accepted: false, reason: 'outputDisabled' };
    service.release(release);
    expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'frameReleased', release });
    expect(replacement.postMessage).toHaveBeenCalledOnce();

    service.receiveFrame.mockImplementationOnce(() => { throw new Error('failed'); });
    replacement.receive({ type: 'frame', attemptId: 'bad:1' });
    expect(replacement.postMessage).toHaveBeenLastCalledWith({ type: 'released', release: expect.objectContaining({ attemptId: 'bad:1', reason: 'invalidPayload' }) });
    replacement.postMessage.mockImplementation(() => { throw new Error('closed'); });
    replacement.receive(null);
    expect(replacement.close).toHaveBeenCalledOnce();

    const failedRelease = attach('Frame', 'audience');
    failedRelease.receive(frameHandshake);
    failedRelease.postMessage.mockImplementation(() => { throw new Error('closed'); });
    service.receiveFrame.mockImplementationOnce(() => { throw new Error('native failure'); });
    failedRelease.receive({ type: 'frame', name: 'audience', attemptId: 'failed', buffer: new ArrayBuffer(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4), width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT });
    expect(failedRelease.close).toHaveBeenCalledOnce();
  });

  it('closes active ports on destroy and rejects queued messages after service shutdown', () => {
    init();
    const frame = attach('Frame', 'audience');
    const audio = attach('Audio', 'stage');
    frame.receive(frameHandshake); audio.receive(audioHandshake);
    command({ type: 'destroy' });
    expect(frame.close).toHaveBeenCalledOnce();
    expect(audio.close).toHaveBeenCalledOnce();
    // A message already queued by Electron can arrive during teardown.
    frame.receive({ type: 'frame', name: 'audience', attemptId: 'late', buffer: new ArrayBuffer(NDI_OUTPUT_WIDTH * NDI_OUTPUT_HEIGHT * 4), width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT });
    audio.receive({ type: 'audio', name: 'stage', buffer: new ArrayBuffer(4), sampleRate: 48000, channels: 1, samplesPerChannel: 1 });
    expect(frame.postMessage).toHaveBeenLastCalledWith({ type: 'fallback', name: 'audience', reason: 'hostUnavailable' });
    expect(audio.postMessage).toHaveBeenLastCalledWith({ type: 'fallback', name: 'stage', reason: 'hostUnavailable' });
  });
});
