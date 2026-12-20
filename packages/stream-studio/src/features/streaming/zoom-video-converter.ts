import { copyZoomVideoFrame } from './zoom-video-frame';

interface PendingConversion {
  fallbackFrame: VideoFrame;
  width: number;
  height: number;
  resolve: (output: ArrayBuffer) => void;
  reject: (error: Error) => void;
}

/** Keeps readback and conversion off the renderer thread when a worker is available. */
export class ZoomVideoConverter {
  private worker: Worker | null = null;
  private pending: PendingConversion | null = null;
  private packed: ArrayBuffer | null = null;
  private output: ArrayBuffer | null = null;
  private closed = false;
  private converting = false;

  constructor() {
    try {
      this.worker = new Worker(new URL('./zoom-video-worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (event: MessageEvent<{ output?: ArrayBuffer; error?: string }>) => {
        const pending = this.pending;
        if (!pending) return;
        this.pending = null;
        pending.fallbackFrame.close();
        if (event.data?.output instanceof ArrayBuffer) {
          this.output = event.data.output;
          pending.resolve(event.data.output);
        } else {
          pending.reject(new Error(event.data?.error || 'Zoom video conversion failed.'));
        }
      };
      this.worker.onerror = (event) => { event.preventDefault(); this.useInlineConversion(); };
      this.worker.onmessageerror = () => this.useInlineConversion();
    } catch {
      // Some Chromium environments cannot start a file-based worker.
      this.worker?.terminate();
      this.worker = null;
    }
  }

  /** The caller closes its frame after this promise settles. Only one conversion may be active. */
  async convert(frame: VideoFrame, width: number, height: number): Promise<ArrayBuffer> {
    if (this.closed) throw new Error('Zoom video conversion has stopped.');
    if (this.converting) throw new Error('A Zoom video frame is already being converted.');
    this.converting = true;
    try {
      return await this.convertFrame(frame, width, height);
    } finally {
      this.converting = false;
    }
  }

  private async convertFrame(frame: VideoFrame, width: number, height: number): Promise<ArrayBuffer> {
    if (!this.worker) return this.convertInline(frame, width, height);
    let fallbackFrame: VideoFrame;
    try {
      fallbackFrame = frame.clone();
    } catch {
      this.worker.terminate();
      this.worker = null;
      return this.convertInline(frame, width, height);
    }
    return new Promise((resolve, reject) => {
      this.pending = { fallbackFrame, width, height, resolve, reject };
      const output = this.output;
      this.output = null;
      try {
        this.worker!.postMessage({ frame, width, height, output }, output ? [frame, output] : [frame]);
      } catch {
        this.useInlineConversion();
      }
    });
  }

  private async convertInline(frame: VideoFrame, width: number, height: number): Promise<ArrayBuffer> {
    const converted = await copyZoomVideoFrame(frame, width, height, this.packed, this.output);
    this.packed = converted.packed;
    this.output = converted.output;
    return converted.output;
  }

  private useInlineConversion(): void {
    this.worker?.terminate();
    this.worker = null;
    this.packed = null;
    this.output = null;
    const pending = this.pending;
    if (!pending) return;
    void this.convertInline(pending.fallbackFrame, pending.width, pending.height).then(
      (output) => {
        if (this.pending === pending) { this.pending = null; pending.resolve(output); }
      },
      (error: unknown) => {
        if (this.pending === pending) {
          this.pending = null;
          pending.reject(error instanceof Error ? error : new Error(String(error)));
        }
      },
    ).finally(() => pending.fallbackFrame.close());
  }

  close(): void {
    this.closed = true;
    this.worker?.terminate();
    this.worker = null;
    this.packed = null;
    this.output = null;
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      pending.fallbackFrame.close();
      pending.reject(new Error('Zoom video conversion has stopped.'));
    }
  }
}
