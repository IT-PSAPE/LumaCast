import type { StreamNdiAPI } from '@lumacast/stream-model';

type AudioFrame = Parameters<StreamNdiAPI['sendAudio']>[1];

/**
 * Preserve sample order while limiting latency if the NDI host stalls. The oldest waiting sound goes first: a moment
 * of missing sound is better than ending the output, picture included. A host that is gone fails the send itself.
 */
export class NdiAudioQueue {
  private readonly pending: AudioFrame[] = [];
  private running = false;
  private closed = false;
  private task: Promise<void> = Promise.resolve();

  constructor(
    private readonly send: (frame: AudioFrame) => Promise<void>,
    private readonly onError: (error: unknown) => void,
    private readonly capacity = 8,
  ) {}

  enqueue(frame: AudioFrame): void {
    if (this.closed) return;
    if (this.pending.length + Number(this.running) >= this.capacity) this.pending.shift();
    this.pending.push(frame);
    if (!this.running) this.start();
  }

  /** Discard unsent audio on stop and wait for the active request. */
  close(): Promise<void> {
    this.closed = true;
    this.pending.length = 0;
    return this.task;
  }

  private start(): void {
    this.running = true;
    this.task = this.drain().finally(() => {
      this.running = false;
      if (!this.closed && this.pending.length) this.start();
    });
  }

  private async drain(): Promise<void> {
    while (!this.closed && this.pending.length) {
      const frame = this.pending.shift()!;
      try { await this.send(frame); }
      catch (error) { if (!this.closed) this.fail(error); }
    }
  }

  private fail(error: unknown): void {
    this.closed = true;
    this.pending.length = 0;
    this.onError(error);
  }
}
