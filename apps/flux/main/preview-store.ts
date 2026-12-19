import { randomUUID } from 'node:crypto';

export interface PreviewStoreLimits {
  /** Ordinary (editing) frames kept; the oldest is dropped first. */
  maxFrames: number;
  /** Named slots (e.g. the unedited original shown by Compare) kept. */
  maxSlots: number;
  /** Total bytes across frames and slots. */
  maxBytes: number;
}

const DEFAULT_LIMITS: PreviewStoreLimits = { maxFrames: 12, maxSlots: 8, maxBytes: 128 * 1024 * 1024 };

/**
 * Bounded in-memory holder for rendered previews. The renderer is handed a
 * `lumaflux://preview/<token>` URL instead of base64 bytes over IPC, so large
 * frames never enter React state or the IPC channel. A slot replaces its own
 * previous entry, which keeps long-lived frames (Compare's original) valid
 * while slider drags churn through ordinary frames.
 */
export class PreviewStore {
  private frames = new Map<string, Buffer>();
  private slots = new Map<string, { token: string; bytes: Buffer }>();
  private bytes = 0;
  constructor(private readonly limits: PreviewStoreLimits = DEFAULT_LIMITS) {}

  put(bytes: Buffer, slot?: string): string {
    const token = randomUUID();
    if (slot !== undefined) {
      const previous = this.slots.get(slot);
      if (previous) this.bytes -= previous.bytes.length;
      this.slots.delete(slot); // re-insert to refresh recency
      this.slots.set(slot, { token, bytes });
      this.bytes += bytes.length;
    } else {
      this.frames.set(token, bytes);
      this.bytes += bytes.length;
    }
    this.evict(token);
    return token;
  }

  get(token: string): Buffer | undefined {
    const frame = this.frames.get(token);
    if (frame) return frame;
    for (const entry of this.slots.values()) if (entry.token === token) return entry.bytes;
    return undefined;
  }

  get size() {
    return this.frames.size + this.slots.size;
  }

  get byteLength() {
    return this.bytes;
  }

  clear() {
    this.frames.clear();
    this.slots.clear();
    this.bytes = 0;
  }

  private dropOldestFrame(keep: string): boolean {
    for (const [token, bytes] of this.frames) {
      if (token === keep) continue;
      this.frames.delete(token);
      this.bytes -= bytes.length;
      return true;
    }
    return false;
  }

  private dropOldestSlot(keep: string): boolean {
    for (const [name, entry] of this.slots) {
      if (entry.token === keep) continue;
      this.slots.delete(name);
      this.bytes -= entry.bytes.length;
      return true;
    }
    return false;
  }

  private evict(keep: string) {
    while (this.frames.size > this.limits.maxFrames && this.dropOldestFrame(keep));
    while (this.slots.size > this.limits.maxSlots && this.dropOldestSlot(keep));
    // The newest entry always survives, even if it alone exceeds the byte cap.
    while (this.bytes > this.limits.maxBytes && (this.dropOldestFrame(keep) || this.dropOldestSlot(keep)));
  }
}
