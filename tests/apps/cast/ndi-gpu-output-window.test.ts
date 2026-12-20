import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultNdiOutputConfigs, NDI_GPU_SCENE_CHANNEL, NDI_GPU_SCENE_READY_CHANNEL, NDI_OUTPUT_HEIGHT, NDI_OUTPUT_WIDTH, type NdiGpuSceneSnapshot } from '@lumacast/protocol';

interface ContentsStub extends EventEmitter {
  mainFrame: object;
  setWindowOpenHandler: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
  startPainting: ReturnType<typeof vi.fn>;
  stopPainting: ReturnType<typeof vi.fn>;
}
interface WindowStub {
  webContents: ContentsStub;
  options: unknown;
  getContentSize: ReturnType<typeof vi.fn>;
  setContentSize: ReturnType<typeof vi.fn>;
  loadURL: ReturnType<typeof vi.fn>;
  destroy: () => void;
}
const electron = vi.hoisted(() => ({ windows: [] as WindowStub[], failLoad: false, ipcMain: null as unknown as EventEmitter }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Contents extends EventEmitter {
    mainFrame = {};
    setZoomFactor = vi.fn();
    setFrameRate = vi.fn();
    setWindowOpenHandler = vi.fn();
    send = vi.fn();
    startPainting = vi.fn();
    stopPainting = vi.fn();
  }
  class Window {
    webContents = new Contents();
    destroyed = false;
    getContentSize = vi.fn(() => [NDI_OUTPUT_WIDTH, NDI_OUTPUT_HEIGHT]);
    setContentSize = vi.fn();
    loadURL = vi.fn(async () => {
      if (electron.failLoad) throw new Error('failed to open private URL');
    });
    isDestroyed() { return this.destroyed; }
    destroy = vi.fn(() => { this.destroyed = true; });
    constructor(public options: unknown) { electron.windows.push(this); }
  }
  electron.ipcMain = new EventEmitter();
  return { BrowserWindow: Window, ipcMain: electron.ipcMain };
});
vi.mock('../../../apps/cast/main/security', () => ({ getDevServerUrl: vi.fn(() => null) }));
import { getDevServerUrl } from '../../../apps/cast/main/security';
import { NdiGpuOutput } from '../../../apps/cast/main/ndi/ndi-gpu-output';

const requireNative = createRequire(import.meta.url);
const nativePath = requireNative.resolve('@lumacast/ndi-native');
const previousNative = requireNative.cache[nativePath];
const native = { exportSharedTexture: vi.fn(), discardSharedTexture: vi.fn() };
requireNative.cache[nativePath] = { id: nativePath, filename: nativePath, loaded: true, exports: native } as NodeModule;
afterAll(() => {
  if (previousNative) requireNative.cache[nativePath] = previousNative;
  else delete requireNative.cache[nativePath];
});

const result = { conversionDurationMs: 2, sendDurationMs: 3, frameBytes: 4 };
function scene(revisionId: string, takeSequenceId?: number): NdiGpuSceneSnapshot {
  return {
    name: 'audience', surface: 'program', revisionId, scene: {}, binding: {}, layerVideo: null,
    ...(takeSequenceId === undefined ? {} : { telemetry: {
      captureDurationMs: 1, readbackDurationMs: 0, skippedCaptures: 0, framesDroppedBackpressure: 0,
      correctiveFrameRetries: 0, takeSequenceId, takeSessionId: 'session',
    } }),
  } as unknown as NdiGpuSceneSnapshot;
}
function texture(overrides: Record<string, unknown> = {}) {
  const platformHandle = process.platform === 'linux'
    ? { nativePixmap: { planes: [{ fd: 3, stride: 4096, offset: 0, size: 8192 }], modifier: '0' } }
    : process.platform === 'win32' ? { ntHandle: Buffer.alloc(8) } : { ioSurface: Buffer.alloc(8) };
  return {
    textureInfo: {
      widgetType: 'frame', pixelFormat: 'bgra', codedSize: { width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT },
      visibleRect: { x: 0, y: 0, width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT }, handle: platformHandle, ...overrides,
    },
    release: vi.fn(),
  };
}
function makeService() {
  let listener: ((state: { audience: boolean; stage: boolean }) => void) | undefined;
  const state = { audience: true, stage: false };
  const configs = createDefaultNdiOutputConfigs();
  return {
    state,
    configs,
    getOutputConfigs: vi.fn(() => configs),
    getOutputState: vi.fn(() => ({ ...state })),
    getGpuTransport: vi.fn(() => ({ supported: true, pid: 123, receiverEndpoint: 'endpoint' })),
    submitGpuFrame: vi.fn(async (_name: string, _handle: unknown, _format: string, _telemetry: unknown) => result),
    reportGpuSourceError: vi.fn(),
    setOutputEnabled: vi.fn((name: 'audience' | 'stage', enabled: boolean) => { state[name] = enabled; listener?.({ ...state }); }),
    onOutputStateChanged: vi.fn((callback: typeof listener) => { listener = callback; return () => { listener = undefined; }; }),
  };
}
function ready(window: WindowStub, revision?: string, senderFrame = window.webContents.mainFrame) {
  electron.ipcMain.emit(NDI_GPU_SCENE_READY_CHANNEL, { sender: window.webContents, senderFrame }, revision);
}
function paint(window: WindowStub, frame?: ReturnType<typeof texture>) { window.webContents.emit('paint', { texture: frame }); }
async function settle() { for (let i = 0; i < 8; i++) await Promise.resolve(); }

beforeEach(() => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - startedAt);
  electron.windows.length = 0;
  electron.failLoad = false;
  electron.ipcMain.removeAllListeners();
  native.exportSharedTexture.mockReset().mockReturnValue({ token: 'lease' });
  native.discardSharedTexture.mockReset();
  vi.mocked(getDevServerUrl).mockReturnValue(null);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('NDI GPU window', () => {
  it('applies the configured capture rate and updates only the affected window', async () => {
    const service = makeService();
    service.state.stage = true;
    service.configs.audience.frameRate = 120;
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('audience-r1'));
    output.publish({ ...scene('stage-r1'), name: 'stage', surface: 'stage' });
    const [audience, stage] = electron.windows;
    const audienceContents = audience.webContents as ContentsStub & { setFrameRate: ReturnType<typeof vi.fn> };
    const stageContents = stage.webContents as ContentsStub & { setFrameRate: ReturnType<typeof vi.fn> };
    expect(audienceContents.setFrameRate).toHaveBeenCalledExactlyOnceWith(120);
    expect(stageContents.setFrameRate).toHaveBeenCalledExactlyOnceWith(30);
    service.configs.audience.frameRate = 60;
    output.invalidate();
    expect(audienceContents.setFrameRate).toHaveBeenLastCalledWith(60);
    expect(stageContents.setFrameRate).toHaveBeenCalledOnce();
    await output.stop();
  });

  it('continues cleanup when stopping painting or destroying a window fails', async () => {
    const service = makeService();
    service.state.stage = true;
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('audience-r1'));
    output.publish({ ...scene('stage-r1'), name: 'stage', surface: 'stage' });
    const [audience, stage] = electron.windows;
    const paintingFailure = new Error('painting failed'), destructionFailure = new Error('destroy failed');
    audience.webContents.stopPainting.mockImplementation(() => { throw paintingFailure; });
    vi.mocked(audience.destroy).mockImplementation(() => { throw destructionFailure; });
    await expect(output.stop()).rejects.toMatchObject({ name: 'AggregateError', errors: [paintingFailure, destructionFailure] });
    expect(stage.webContents.stopPainting).toHaveBeenCalledOnce();
    expect(audience.destroy).toHaveBeenCalledOnce();
    expect(stage.destroy).toHaveBeenCalledOnce();
    expect(electron.ipcMain.listenerCount(NDI_GPU_SCENE_READY_CHANNEL)).toBe(0);
  });

  it('waits for every queue and destroys every window when a texture release fails', async () => {
    const service = makeService();
    service.state.stage = true;
    let finishAudience!: (value: typeof result) => void;
    let finishStage!: (value: typeof result) => void;
    service.submitGpuFrame
      .mockReturnValueOnce(new Promise((resolve) => { finishAudience = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { finishStage = resolve; }));
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('audience-r1'));
    output.publish({ ...scene('stage-r1'), name: 'stage', surface: 'stage' });
    const [audience, stage] = electron.windows;
    ready(audience, 'audience-r1'); ready(stage, 'stage-r1');
    const failed = texture(), slow = texture();
    const failure = new Error('GPU device lost');
    failed.release.mockImplementation(() => { throw failure; });
    paint(audience, failed); paint(stage, slow);
    const stopping = output.stop();
    const rejected = expect(stopping).rejects.toBe(failure);
    finishAudience(result); await settle();
    expect(audience.destroy).not.toHaveBeenCalled();
    expect(stage.destroy).not.toHaveBeenCalled();
    finishStage(result);
    await rejected;
    expect(failed.release).toHaveBeenCalledOnce();
    expect(slow.release).toHaveBeenCalledOnce();
    expect(audience.destroy).toHaveBeenCalledOnce();
    expect(stage.destroy).toHaveBeenCalledOnce();
    expect(electron.ipcMain.listenerCount(NDI_GPU_SCENE_READY_CHANNEL)).toBe(0);
  });

  it('commits a scene while disabled and starts capture when the output is enabled', async () => {
    const service = makeService();
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('r1'));
    output.publish(scene('r2'));
    const window = electron.windows[0];
    expect(window.webContents.send).not.toHaveBeenCalled();
    service.setOutputEnabled('audience', false);
    ready(window, 'r2');
    expect(window.webContents.startPainting).not.toHaveBeenCalled();
    service.setOutputEnabled('audience', true);
    expect(window.webContents.startPainting).toHaveBeenCalledOnce();
    vi.mocked(window.getContentSize).mockReturnValue([0, 0]);
    const invalidSize = texture({ codedSize: { width: 1, height: 1 } });
    paint(window, invalidSize);
    expect(window.setContentSize).not.toHaveBeenCalled();
    expect(invalidSize.release).toHaveBeenCalledOnce();
    window.destroy();
    vi.advanceTimersByTime(250);
    expect(window.webContents.startPainting).toHaveBeenCalledOnce();
    output.invalidate();
    await output.stop();
    expect(window.destroy).toHaveBeenCalledOnce();
  });

  it('keeps output revisions and readiness scoped to the sending window', async () => {
    const service = makeService();
    service.state.stage = true;
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('audience-r1'));
    output.publish({ ...scene('stage-r1'), name: 'stage', surface: 'stage' });
    const [audience, stage] = electron.windows;
    electron.ipcMain.emit(NDI_GPU_SCENE_READY_CHANNEL, { sender: stage.webContents, senderFrame: null }, 'stage-r1');
    ready(stage, 'audience-r1');
    expect(audience.webContents.startPainting).not.toHaveBeenCalled();
    expect(stage.webContents.startPainting).not.toHaveBeenCalled();
    ready(stage, 'stage-r1');
    expect(stage.webContents.startPainting).toHaveBeenCalledOnce();
    expect(audience.webContents.startPainting).not.toHaveBeenCalled();
    const frame = texture(); paint(stage, frame); await settle();
    expect(service.submitGpuFrame).toHaveBeenCalledWith('stage', expect.any(Object), 'bgra', expect.any(Object));
    expect(frame.release).toHaveBeenCalledOnce();
    ready(audience, 'audience-r1');
    expect(audience.webContents.startPainting).toHaveBeenCalledOnce();
    await output.stop();
  });

  it('commits only trusted current revisions and submits a leased texture with telemetry', async () => {
    const service = makeService();
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('r1', 1));
    const window = electron.windows[0];
    expect(window.options).toMatchObject({ show: false, transparent: true, webPreferences: { offscreen: { useSharedTexture: true } } });
    expect(window.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' });
    const preventDefault = vi.fn();
    window.webContents.emit('will-navigate', { preventDefault });
    window.webContents.emit('will-attach-webview', { preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(window.loadURL.mock.calls[0][0]).toContain('view=ndi-output&output=audience');

    ready(window, 'r1', {});
    const premature = texture(); paint(window, premature);
    expect(premature.release).toHaveBeenCalledOnce();
    expect(window.webContents.send).not.toHaveBeenCalled();
    ready(window);
    expect(window.webContents.send).toHaveBeenLastCalledWith(NDI_GPU_SCENE_CHANNEL, scene('r1', 1));
    ready(window, 'stale');
    expect(window.webContents.startPainting).not.toHaveBeenCalled();
    ready(window, 'r1');
    expect(window.webContents.startPainting).toHaveBeenCalledOnce();
    const frame = texture(); paint(window, frame);
    await settle();
    expect(native.exportSharedTexture).toHaveBeenCalledWith(expect.any(Object), 123, 'endpoint');
    expect(service.submitGpuFrame).toHaveBeenCalledWith('audience', { token: 'lease' }, 'bgra', expect.objectContaining({
      attemptId: 'r1:1', takeSequenceId: 1, framesDroppedBackpressure: 0, dropReasons: { backpressure: 0 },
      mainReceivedAtMs: expect.any(Number),
    }));
    expect(frame.release).toHaveBeenCalledOnce();
    expect(native.discardSharedTexture).not.toHaveBeenCalled();

    output.publish(scene('r1', 1));
    expect(window.webContents.startPainting).toHaveBeenCalledOnce();
    output.publish(scene('r1', 2));
    expect(window.webContents.startPainting).toHaveBeenCalledTimes(2);
    output.publish(scene('r2', 3));
    const stale = texture(); paint(window, stale);
    expect(stale.release).toHaveBeenCalledOnce();
    ready(window, 'r1');
    ready(window, 'r2');
    expect(window.webContents.startPainting).toHaveBeenCalledTimes(3);
    await output.stop();
    expect(window.destroy).toHaveBeenCalledOnce();
    expect(electron.ipcMain.listenerCount(NDI_GPU_SCENE_READY_CHANNEL)).toBe(0);
  });

  it('replaces pending textures, handles submission failure, and drains before destroying', async () => {
    const service = makeService();
    let finish!: (value: typeof result) => void;
    service.submitGpuFrame.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('r1'));
    const window = electron.windows[0]; ready(window, 'r1');
    const first = texture(), replaced = texture(), last = texture();
    paint(window, first); paint(window, replaced); paint(window, last);
    expect(replaced.release).toHaveBeenCalledOnce();
    finish(result); await settle();
    await vi.advanceTimersByTimeAsync(34);
    expect(service.submitGpuFrame).toHaveBeenCalledTimes(2);
    expect(service.submitGpuFrame.mock.calls[1]?.[3]).toMatchObject({ framesDroppedBackpressure: 1, dropReasons: { backpressure: 1 } });
    expect(first.release).toHaveBeenCalledOnce();
    expect(last.release).toHaveBeenCalledOnce();

    service.submitGpuFrame.mockImplementationOnce(() => { throw new Error('dispatch failed'); });
    const failed = texture(); paint(window, failed); await vi.advanceTimersByTimeAsync(34);
    expect(native.discardSharedTexture).toHaveBeenCalledWith({ token: 'lease' });
    expect(failed.release).toHaveBeenCalledOnce();
    native.exportSharedTexture.mockImplementationOnce(() => { throw new Error('bad handle'); });
    const bad = texture(); paint(window, bad); await vi.advanceTimersByTimeAsync(34);
    expect(service.reportGpuSourceError).toHaveBeenCalledWith('bad handle');
    expect(bad.release).toHaveBeenCalledOnce();
    native.exportSharedTexture.mockImplementationOnce(() => { throw 'invalid texture'; });
    const invalid = texture(); paint(window, invalid); await vi.advanceTimersByTimeAsync(34);
    expect(service.reportGpuSourceError).toHaveBeenCalledWith('invalid texture');
    expect(invalid.release).toHaveBeenCalledOnce();
    service.submitGpuFrame.mockRejectedValueOnce(new Error('native send failed'));
    const rejected = texture(); paint(window, rejected); await vi.advanceTimersByTimeAsync(34);
    expect(rejected.release).toHaveBeenCalledOnce();
    expect(native.discardSharedTexture).toHaveBeenCalledTimes(1);

    let complete!: (value: typeof result) => void;
    service.submitGpuFrame.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
    const active = texture(), pending = texture(); paint(window, active);
    await vi.advanceTimersByTimeAsync(34);
    paint(window, pending);
    const stopped = output.stop();
    expect(output.stop()).toBe(stopped);
    expect(pending.release).toHaveBeenCalledOnce();
    expect(window.destroy).not.toHaveBeenCalled();
    complete(result); await stopped;
    expect(active.release).toHaveBeenCalledOnce();
    expect(window.destroy).toHaveBeenCalledOnce();
    output.publish(scene('r2'));
    expect(electron.windows).toHaveLength(1);
  });

  it('recovers size mismatch, rejects invalid texture data and stops painting when disabled', async () => {
    const service = makeService();
    const output = new NdiGpuOutput(service as never, '/build/main');
    service.state.audience = false;
    output.publish(scene('off'));
    expect(electron.windows).toHaveLength(0);
    service.state.audience = true;
    output.publish(scene('r1'));
    const window = electron.windows[0]; ready(window, 'r1');
    const wrongSize = texture({ codedSize: { width: NDI_OUTPUT_WIDTH * 2, height: NDI_OUTPUT_HEIGHT * 2 } });
    paint(window, wrongSize);
    expect(window.setContentSize).toHaveBeenCalledWith(NDI_OUTPUT_WIDTH / 2, NDI_OUTPUT_HEIGHT / 2);
    expect(wrongSize.release).toHaveBeenCalledOnce();
    const invalid = texture({ pixelFormat: 'unknown' }); paint(window, invalid);
    expect(invalid.release).toHaveBeenCalledOnce();
    paint(window);
    service.getGpuTransport.mockReturnValueOnce({ supported: false, pid: 0, receiverEndpoint: '' });
    const unavailable = texture(); paint(window, unavailable); await settle();
    expect(service.reportGpuSourceError).toHaveBeenCalledWith('Native GPU output unavailable');
    expect(unavailable.release).toHaveBeenCalledOnce();
    service.setOutputEnabled('audience', false);
    const disabled = texture(); paint(window, disabled);
    expect(disabled.release).toHaveBeenCalledOnce();
    service.setOutputEnabled('audience', true);
    output.invalidate();
    expect(window.webContents.startPainting.mock.calls.length).toBeGreaterThanOrEqual(3);
    await output.stop();
  });

  it('reports a missing shared texture after the capture retry window', async () => {
    const service = makeService();
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('r1'));
    const window = electron.windows[0];
    output.invalidate();
    expect(window.webContents.startPainting).not.toHaveBeenCalled();
    ready(window, 'r1');
    vi.advanceTimersByTime(5000);
    expect(window.webContents.startPainting).toHaveBeenCalledTimes(20);
    expect(service.reportGpuSourceError).toHaveBeenCalledWith('NDI audience did not produce a shared texture');
    output.publish(scene('r1'));
    vi.advanceTimersByTime(5000);
    expect(window.webContents.startPainting).toHaveBeenCalledTimes(20);
    await output.stop();
  });

  it.each([
    ['loadURL rejection', 'renderer failed to load'],
    ['did-fail-load', 'renderer failed: load error'],
    ['preload-error', 'preload failed'],
  ])('contains %s and releases only the failed output once', async (signal, reason) => {
    const service = makeService();
    service.state.stage = true;
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish({ ...scene('stage-r1'), name: 'stage', surface: 'stage' });
    electron.failLoad = true;
    output.publish(scene('r1'));
    const [stage, audience] = electron.windows;
    if (signal === 'did-fail-load') audience.webContents.emit(signal, {}, -2, 'load error', 'private URL', true);
    if (signal === 'preload-error') audience.webContents.emit(signal, {}, 'private URL', new Error('bridge failure'));
    await settle();
    expect(service.reportGpuSourceError).toHaveBeenCalledExactlyOnceWith('NDI audience ' + reason);
    expect(service.setOutputEnabled).toHaveBeenCalledExactlyOnceWith('audience', false);
    expect(audience.destroy).toHaveBeenCalledOnce();
    expect(stage.destroy).not.toHaveBeenCalled();
    await output.stop();
    expect(stage.destroy).toHaveBeenCalledOnce();
    expect(audience.destroy).toHaveBeenCalledOnce();
  });

  it('reports renderer failures and cleans up a crashed window', async () => {
    vi.mocked(getDevServerUrl).mockReturnValue('http://localhost:1234/');
    const service = makeService();
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('r1'));
    const window = electron.windows[0];
    expect(window.loadURL.mock.calls[0][0]).toContain('http://localhost:1234/');
    window.webContents.emit('did-fail-load', {}, -1, 'subframe error', 'url', false);
    expect(service.reportGpuSourceError).not.toHaveBeenCalled();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    window.webContents.emit('console-message', { message: 'hello' });
    window.webContents.emit('render-process-gone');
    await settle();
    expect(service.reportGpuSourceError).toHaveBeenCalledWith('NDI audience renderer exited unexpectedly');
    expect(service.setOutputEnabled).toHaveBeenCalledWith('audience', false);
    expect(window.destroy).toHaveBeenCalledOnce();
    await output.stop();
  });

  it('cleans up a crashed renderer even when a texture release fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = makeService();
    let finish!: (value: typeof result) => void;
    service.submitGpuFrame.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('r1'));
    const window = electron.windows[0]; ready(window, 'r1');
    const frame = texture(), failure = new Error('device lost');
    frame.release.mockImplementation(() => { throw failure; });
    paint(window, frame);
    window.webContents.emit('render-process-gone');
    window.webContents.emit('render-process-gone');
    finish(result); await settle();
    expect(window.destroy).toHaveBeenCalledOnce();
    expect(service.setOutputEnabled).toHaveBeenCalledExactlyOnceWith('audience', false);
    expect(service.reportGpuSourceError).toHaveBeenCalledWith('NDI audience texture release failed: device lost');
    expect(service.reportGpuSourceError).toHaveBeenCalledWith('NDI audience renderer exited unexpectedly');
    expect(log).toHaveBeenCalledWith('[ndi-gpu:audience] Renderer cleanup failed:', failure);
    await output.stop();
  });

  it('handles a failed release for an uncommitted texture without escaping the paint event', async () => {
    const service = makeService();
    const output = new NdiGpuOutput(service as never, '/build/main');
    output.publish(scene('r1'));
    const window = electron.windows[0];
    const frame = texture(), failure = new Error('device lost before commit');
    frame.release.mockImplementation(() => { throw failure; });
    expect(() => paint(window, frame)).not.toThrow();
    expect(service.reportGpuSourceError).toHaveBeenCalledWith('NDI audience texture release failed: device lost before commit');
    await expect(output.stop()).rejects.toBe(failure);
    expect(window.destroy).toHaveBeenCalledOnce();
  });
});
