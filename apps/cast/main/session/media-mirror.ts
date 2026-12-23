import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import type { SessionClock } from './service-contract';

export interface MediaMirrorOptions {
  clock: SessionClock;
  retryMs: number;
  /** Most urgent first. */
  missing(): Promise<string[]>;
  fetch(fileName: string): Promise<Response | null>;
  receive(fileName: string, body: AsyncIterable<Uint8Array>): Promise<void>;
  onPending(count: number): void;
}

/** Copies the project's library files here one after another, so the show carries on without the host. */
export class MediaMirror {
  /** Files nobody could give us, and when to ask again. */
  private readonly retryAt = new Map<string, number>();
  private dirty = false;
  private stopped = false;
  private wake: (() => void) | null = null;

  constructor(private readonly options: MediaMirrorOptions) {
    void this.run();
  }

  /** The project or what is live has changed, and with it what is missing or urgent. */
  refresh(): void {
    this.dirty = true;
    this.wake?.();
  }

  stop(): void {
    this.stopped = true;
    this.wake?.();
  }

  private async run(): Promise<void> {
    const { clock, retryMs } = this.options;
    while (!this.stopped) {
      this.dirty = false;
      try {
        await this.pass(await this.options.missing());
      } catch (error) {
        console.warn('[Session] Library files could not be listed:', error);
      }
      if (this.stopped || this.dirty) continue;
      await new Promise<void>((resolve) => {
        const done = () => {
          clock.clearTimeout(timer);
          this.wake = null;
          resolve();
        };
        const timer = clock.setTimeout(done, retryMs);
        this.wake = done;
      });
    }
  }

  /** A change starts a new list, but only once this one has moved a file on: under steady edits there is always another. */
  private async pass(names: string[]): Promise<void> {
    const { clock, retryMs } = this.options;
    let pending = names.length;
    if (this.stopped) return;
    this.options.onPending(pending);
    let tried = false;
    for (const name of names) {
      if (this.stopped || (this.dirty && tried)) return;
      if ((this.retryAt.get(name) ?? 0) > clock.now()) continue;
      tried = true;
      if (await this.copy(name)) {
        this.retryAt.delete(name);
        pending -= 1;
        if (!this.stopped) this.options.onPending(pending);
      } else {
        this.retryAt.set(name, clock.now() + retryMs);
      }
    }
  }

  private async copy(name: string): Promise<boolean> {
    try {
      const response = await this.options.fetch(name);
      if (!response?.body) return false;
      await this.options.receive(name, Readable.fromWeb(response.body as ReadableStream<Uint8Array>) as AsyncIterable<Uint8Array>);
      return true;
    } catch (error) {
      if (!this.stopped) console.warn(`[Session] ${name} could not be copied:`, error);
      return false;
    }
  }
}
