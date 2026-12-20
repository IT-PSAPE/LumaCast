import { BrowserWindow, ipcMain, type OffscreenSharedTexture } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as NdiNative from '@lumacast/ndi-native';
function nativeModule(): typeof NdiNative { return require('@lumacast/ndi-native') as typeof NdiNative; }
import { NDI_DEFAULT_FRAME_RATE, NDI_GPU_SCENE_CHANNEL, NDI_GPU_SCENE_READY_CHANNEL, NDI_OUTPUT_HEIGHT, NDI_OUTPUT_WIDTH, type NdiFrameRate, type NdiGpuSceneSnapshot, type NdiOutputName } from '@lumacast/protocol';
import { NdiServiceProxy } from './ndi-service-proxy';
import { GpuFrameQueue } from './gpu-frame-queue';
import { readGpuFrameMetadata, type GpuFrameMetadata } from './gpu-texture-metadata';
import { GpuFrameRefresh } from './gpu-frame-refresh';
import { getDevServerUrl } from '../security';
import { createNdiGpuWebPreferences } from '../web-preferences';

interface Lease { texture: OffscreenSharedTexture; frame: GpuFrameMetadata; snapshot: NdiGpuSceneSnapshot; refreshId: number; release(): void }
interface Output { window: BrowserWindow; refresh: GpuFrameRefresh; queue: GpuFrameQueue<Lease>; snapshot: NdiGpuSceneSnapshot; committed: NdiGpuSceneSnapshot | null; ready: boolean; frameRate: NdiFrameRate }

function attemptCleanup(errors: unknown[], cleanup: () => void): void {
  try { cleanup(); } catch (error) { errors.push(error); }
}

function throwCleanupErrors(errors: unknown[]): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Failed to stop NDI GPU output');
}

/** Electron owns texture leases; the utility host owns imported native surfaces. */
export class NdiGpuOutput {
  private outputs = new Map<NdiOutputName, Output>();
  private stopped = false;
  private stopPromise: Promise<void> | null = null;
  private nextAttempt = 0;
  private unsubscribe: () => void;
  private readonly onReady = (event: Electron.IpcMainEvent, revisionId?: string) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
    for (const output of this.outputs.values()) {
      if (output.window.webContents !== event.sender) continue;
      output.ready = true;
      if (!revisionId) { this.sendScene(output); return; }
      if (revisionId !== output.snapshot.revisionId) return;
      output.committed = output.snapshot;
      if (this.service.getOutputState()[output.snapshot.name]) {
        this.requestFrame(output);
      }
    }
  };

  constructor(private readonly service: NdiServiceProxy, private readonly mainDirectory: string) {
    ipcMain.on(NDI_GPU_SCENE_READY_CHANNEL, this.onReady);
    this.unsubscribe = service.onOutputStateChanged((state) => {
      for (const [name, output] of this.outputs) {
        if (state[name] && output.committed) { this.requestFrame(output, true); }
        else {
          output.refresh.accept(output.refresh.id);
          output.queue.discardPending();
          output.window.webContents.stopPainting();
        }
      }
    });
  }

  publish(snapshot: NdiGpuSceneSnapshot): void {
    if (this.stopped || !this.service.getOutputState()[snapshot.name]) return;
    let output = this.outputs.get(snapshot.name);
    if (!output) {
      output = this.create(snapshot);
      this.outputs.set(snapshot.name, output);
    } else {
      if (output.snapshot.revisionId !== snapshot.revisionId) {
        output.committed = null;
        output.refresh.accept(output.refresh.id);
        output.queue.discardPending();
        output.window.webContents.stopPainting();
      }
      output.snapshot = snapshot;
      if (output.committed?.revisionId === snapshot.revisionId) {
        output.committed = snapshot;
        if (snapshot.telemetry?.takeSequenceId !== undefined) this.requestFrame(output);
      }
      if (output.ready) this.sendScene(output);
    }
  }

  invalidate(): void {
    for (const output of this.outputs.values()) {
      if (output.window.isDestroyed()) continue;
      const frameRate = this.service.getOutputConfigs()[output.snapshot.name].frameRate ?? NDI_DEFAULT_FRAME_RATE;
      if (frameRate !== output.frameRate) {
        if (Math.round(frameRate) !== Math.round(output.frameRate)) output.window.webContents.setFrameRate(Math.round(frameRate));
        output.queue.setFrameRate(frameRate);
        output.frameRate = frameRate;
      }
      if (this.service.getOutputState()[output.snapshot.name]) this.requestFrame(output, true);
    }
  }

  stop(): Promise<void> { return this.stopPromise ??= this.stopImpl(); }

  private async stopImpl(): Promise<void> {
    this.stopped = true;
    const errors: unknown[] = [];
    attemptCleanup(errors, this.unsubscribe);
    attemptCleanup(errors, () => ipcMain.removeListener(NDI_GPU_SCENE_READY_CHANNEL, this.onReady));
    const outputs = [...this.outputs.values()];
    for (const output of outputs) {
      attemptCleanup(errors, () => output.refresh.stop());
      attemptCleanup(errors, () => { if (!output.window.isDestroyed()) output.window.webContents.stopPainting(); });
    }
    const drained = await Promise.allSettled(outputs.map((output) => output.queue.stop()));
    for (const result of drained) if (result.status === 'rejected') errors.push(result.reason);
    for (const output of outputs) {
      attemptCleanup(errors, () => { if (!output.window.isDestroyed()) output.window.destroy(); });
    }
    this.outputs.clear();
    throwCleanupErrors(errors);
  }

  private requestFrame(output: Output, force = false): void {
    // Electron 35 invalidate() composites only the bitmap backing. Restarting
    // its video capturer requests a fresh shared texture even for a static scene.
    const snapshot = output.committed;
    if (!snapshot) return;
    // Clock updates retain scene/take identity. Restarting their capturer on
    // every update interrupts video and invalidates slow native completions.
    const key = JSON.stringify([snapshot.revisionId,
      snapshot.telemetry?.takeSessionId ?? null, snapshot.telemetry?.takeSequenceId ?? null]);
    output.refresh.request(key, force);
  }

  private sendScene(output: Output): void {
    output.window.webContents.send(NDI_GPU_SCENE_CHANNEL, output.snapshot);
  }

  private create(snapshot: NdiGpuSceneSnapshot): Output {
    const window = new BrowserWindow({
      width: NDI_OUTPUT_WIDTH, height: NDI_OUTPUT_HEIGHT, show: false, transparent: true,
      useContentSize: true, frame: false, backgroundColor: '#00000000',
      webPreferences: createNdiGpuWebPreferences(path.join(this.mainDirectory, '../preload/ndi-gpu-preload.js')),
    });
    window.webContents.setZoomFactor(1);
    const frameRate = this.service.getOutputConfigs()[snapshot.name].frameRate ?? NDI_DEFAULT_FRAME_RATE;
    window.webContents.setFrameRate(Math.round(frameRate));
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.on('will-attach-webview', (event) => event.preventDefault());
    let reportedReplacements = 0;
    const queue = new GpuFrameQueue<Lease>(async (lease) => {
      if (this.stopped || !this.service.getOutputState()[snapshot.name]) throw new Error('NDI output stopped');
      const transport = this.service.getGpuTransport();
      if (!transport?.supported) {
        this.service.reportGpuSourceError('Native GPU output unavailable');
        throw new Error('Native GPU output unavailable');
      }
      let handle;
      try { handle = nativeModule().exportSharedTexture(lease.frame.textureInfo, transport.pid, transport.receiverEndpoint); }
      catch (error) {
        this.service.reportGpuSourceError(error instanceof Error ? error.message : String(error));
        throw error;
      }
      let handedOff = false;
      try {
        const replacements = queue.report().replaced;
        const drops = replacements - reportedReplacements;
        reportedReplacements = replacements;
        const telemetry = {
          captureDurationMs: 0, readbackDurationMs: 0, skippedCaptures: 0,
          correctiveFrameRetries: 0,
          ...lease.snapshot.telemetry,
          framesDroppedBackpressure: drops,
          dropReasons: { backpressure: drops },
          attemptId: `${lease.snapshot.revisionId}:${++this.nextAttempt}`,
          captureStartedAtMs: Date.now(), mainReceivedAtMs: Date.now(),
        };
        const promise = this.service.submitGpuFrame(snapshot.name, handle, lease.frame.pixelFormat, telemetry);
        handedOff = true;
        const result = await promise;
        output.refresh.accept(lease.refreshId);
        return result;
      } finally { if (!handedOff) nativeModule().discardSharedTexture(handle); }
    }, 30, (error) => {
      this.service.reportGpuSourceError(`NDI ${snapshot.name} texture release failed: ${error instanceof Error ? error.message : String(error)}`);
    }, frameRate);
    const refresh = new GpuFrameRefresh(() => {
      if (this.stopped || window.isDestroyed() || !this.service.getOutputState()[snapshot.name]) return;
      window.webContents.stopPainting();
      window.webContents.startPainting();
    }, () => this.service.reportGpuSourceError(`NDI ${snapshot.name} did not produce a shared texture`));
    const output: Output = { window, queue, refresh, snapshot, committed: null, ready: false, frameRate };
    window.webContents.on('paint', (event) => {
      const texture = event.texture;
      if (!texture) return;
      const info = texture.textureInfo;
      if (info.widgetType === 'frame' && (info.codedSize.width !== NDI_OUTPUT_WIDTH || info.codedSize.height !== NDI_OUTPUT_HEIGHT)) {
        const [contentWidth] = window.getContentSize();
        const factor = info.codedSize.width / contentWidth;
        if (factor > 0 && Number.isFinite(factor)) window.setContentSize(Math.round(NDI_OUTPUT_WIDTH / factor), Math.round(NDI_OUTPUT_HEIGHT / factor));
        queue.releaseFrame(texture); return;
      }
      const frame = readGpuFrameMetadata(info, process.platform);
      if (!output.committed || !this.service.getOutputState()[snapshot.name] || !frame) { queue.releaseFrame(texture); return; }
      queue.offer({ texture, frame, snapshot: output.committed, refreshId: refresh.id, release: () => texture.release() });
    });
    let failed = false;
    const failRenderer = (reason: string) => {
      if (this.stopped || failed) return;
      failed = true;
      void (async () => {
        const errors: unknown[] = [];
        attemptCleanup(errors, () => refresh.stop());
        try { await queue.stop(); } catch (error) { errors.push(error); }
        attemptCleanup(errors, () => { if (!window.isDestroyed()) window.destroy(); });
        if (this.outputs.get(snapshot.name) === output) this.outputs.delete(snapshot.name);
        if (!this.stopped) {
          attemptCleanup(errors, () => this.service.reportGpuSourceError(`NDI ${snapshot.name} ${reason}`));
          attemptCleanup(errors, () => this.service.setOutputEnabled(snapshot.name, false));
        }
        throwCleanupErrors(errors);
      })().catch((error: unknown) => console.error(`[ndi-gpu:${snapshot.name}] Renderer cleanup failed:`, error));
    };
    window.webContents.on('render-process-gone', () => failRenderer('renderer exited unexpectedly'));
    window.webContents.on('did-fail-load', (_event, _code, description, _url, isMainFrame) => {
      if (isMainFrame) failRenderer(`renderer failed: ${description}`);
    });
    window.webContents.on('preload-error', () => failRenderer('preload failed'));
    window.webContents.on('console-message', (event) => console.log(`[ndi-gpu:${snapshot.name}] ${event.message}`));
    const devServerUrl = getDevServerUrl();
    const url = devServerUrl
      ? new URL(devServerUrl)
      : pathToFileURL(path.join(this.mainDirectory, '../renderer/index.html'));
    url.searchParams.set('view', 'ndi-output');
    url.searchParams.set('output', snapshot.name);
    // A single failed navigation can emit did-fail-load and reject loadURL.
    // Contain both signals here so the rest of the show stays on air.
    void window.loadURL(url.toString()).catch(() => failRenderer('renderer failed to load'));
    return output;
  }
}
