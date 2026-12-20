export interface BrowserFrame {
  frame: ArrayBuffer;
  sequence: number;
  sessionToken: string;
}

interface DecodingFrame {
  sequence: number;
  url: string;
}

/** Decode offscreen and retain the last good image until its replacement is
 * ready. This prevents the canvas from seeing an incomplete <img> while a
 * JPEG loads. At most one decode and one newer pending frame are retained. */
export class BrowserFramePresenter {
  private decoding: DecodingFrame | null = null;
  private pending: BrowserFrame | null = null;
  private displayed: HTMLImageElement;
  private displayedUrl: string | null = null;
  private ready = false;
  private failed = false;
  private disposed = false;

  constructor(
    private readonly initial: HTMLImageElement,
    private readonly publish: (image: HTMLImageElement) => void,
    private readonly status: (ready: boolean) => void,
    private readonly acknowledge: (sequence: number) => void,
    private readonly isCurrent: (sessionToken: string) => boolean,
  ) {
    this.displayed = initial;
  }

  get image(): HTMLImageElement { return this.displayed; }

  accept(frame: BrowserFrame): void {
    if (this.disposed || !this.isCurrent(frame.sessionToken)) { this.acknowledge(frame.sequence); return; }
    if (this.decoding) {
      if (this.pending) this.acknowledge(this.pending.sequence);
      this.pending = frame;
      return;
    }
    this.decode(frame);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.decoding) {
      URL.revokeObjectURL(this.decoding.url);
      this.acknowledge(this.decoding.sequence);
      this.decoding = null;
    }
    if (this.pending) this.acknowledge(this.pending.sequence);
    this.pending = null;
    if (this.displayedUrl) URL.revokeObjectURL(this.displayedUrl);
    this.displayedUrl = null;
  }

  /** Clear a workspace's frames while allowing a still-mounted source to
   * receive frames again if its runtime ID is reused. */
  reset(): void {
    if (this.disposed) return;
    if (this.decoding) {
      URL.revokeObjectURL(this.decoding.url);
      this.acknowledge(this.decoding.sequence);
      this.decoding = null;
    }
    if (this.pending) this.acknowledge(this.pending.sequence);
    this.pending = null;
    if (this.displayedUrl) URL.revokeObjectURL(this.displayedUrl);
    this.displayedUrl = null;
    this.displayed = this.initial;
    this.ready = false;
    this.failed = false;
    this.publish(this.initial);
  }

  private decode(frame: BrowserFrame): void {
    if (!this.isCurrent(frame.sessionToken)) { this.acknowledge(frame.sequence); return; }
    let url: string;
    try {
      url = URL.createObjectURL(new Blob([frame.frame], { type: 'image/jpeg' }));
    } catch {
      this.failedFrame(frame.sequence);
      return;
    }
    const decoding = { sequence: frame.sequence, url };
    this.decoding = decoding;
    const image = new Image();
    image.src = url;
    void image.decode().then(() => {
      if (this.disposed || this.decoding !== decoding) return;
      if (!this.isCurrent(frame.sessionToken)) { URL.revokeObjectURL(url); return; }
      if (!image.naturalWidth || !image.naturalHeight) throw new Error('Invalid browser frame.');
      image.dataset.browserFrameUrl = url;
      image.dataset.browserFrameWidth = String(image.naturalWidth);
      image.dataset.browserFrameHeight = String(image.naturalHeight);
      image.dataset.sourceUnavailable = 'false';
      const previousUrl = this.displayedUrl;
      this.displayed = image;
      this.displayedUrl = url;
      this.publish(image);
      if (previousUrl) URL.revokeObjectURL(previousUrl);
      if (!this.ready) {
        this.ready = true;
        this.failed = false;
        this.status(true);
      }
    }).catch(() => {
      if (this.disposed || this.decoding !== decoding) return;
      URL.revokeObjectURL(url);
      if (!this.ready && !this.failed) { this.failed = true; this.status(false); }
    }).finally(() => {
      if (this.disposed || this.decoding !== decoding) return;
      this.decoding = null;
      this.acknowledge(frame.sequence);
      const next = this.pending;
      this.pending = null;
      if (next) this.decode(next);
    });
  }

  private failedFrame(sequence: number): void {
    if (!this.ready && !this.failed) { this.failed = true; this.status(false); }
    this.acknowledge(sequence);
  }
}
