/** Electron owns the paint cadence. Keep at most one frame in IPC and one
 * unencoded paint, replacing the latter whenever a newer paint arrives. */
export interface BrowserPaintImage {
  isEmpty(): boolean;
  toJPEG(quality: number): Buffer;
}

let nextSequence = 0;

export class BrowserFramePump {
  private active = true;
  private disposed = false;
  private outstanding: number | null = null;
  private latest: BrowserPaintImage | null = null;

  constructor(private readonly send: (frame: ArrayBuffer, sequence: number) => boolean) {}

  setActive(active: boolean): void {
    this.active = active;
    if (!active) this.latest = null;
  }

  paint(image: BrowserPaintImage): void {
    if (this.disposed || !this.active || image.isEmpty()) return;
    if (this.outstanding !== null) {
      this.latest = image;
      return;
    }
    this.sendImage(image);
  }

  acknowledge(sequence: number): void {
    if (this.outstanding !== sequence) return;
    this.outstanding = null;
    const image = this.latest;
    this.latest = null;
    if (image && this.active && !this.disposed) this.sendImage(image);
  }

  /** A newly attached renderer cannot acknowledge frames sent to its predecessor. */
  restart(): void {
    this.outstanding = null;
    this.latest = null;
  }

  dispose(): void {
    this.disposed = true;
    this.latest = null;
    this.outstanding = null;
  }

  private sendImage(image: BrowserPaintImage): void {
    try {
      // Higher quality preserves small text and colored edges in browser pages.
      const jpeg = image.toJPEG(90);
      const frame = Uint8Array.from(jpeg).buffer;
      const sequence = ++nextSequence;
      this.outstanding = sequence;
      if (!this.send(frame, sequence)) this.outstanding = null;
    } catch {
      this.outstanding = null;
      // The offscreen image can be invalidated while its window closes.
    }
  }
}
