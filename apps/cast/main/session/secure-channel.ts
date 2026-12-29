import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';

/** Urgent small messages, ordered project data, and droppable pictures. Each lane keeps its own order. */
export const LANE = { control: 0, project: 1, frame: 2 } as const;
export type Lane = (typeof LANE)[keyof typeof LANE];
const LANES: readonly Lane[] = [LANE.control, LANE.project, LANE.frame];

const LENGTH_BYTES = 4;
const HEADER_BYTES = 2;
const TAG_BYTES = 16;
/** Small enough that a heartbeat never waits long behind a snapshot. */
const FRAGMENT_BYTES = 64 * 1024;
const MAX_FRAME_BYTES = HEADER_BYTES + FRAGMENT_BYTES + TAG_BYTES;
const EMPTY = Buffer.alloc(0);
/** For everything `finish` does. The other side may have stopped reading, and quitting waits for this. */
const FINISH_MS = 1_500;

export type LaneLimits = Record<Lane, number>;

export interface SecureChannelOptions {
  socket: Duplex;
  sendKey: Buffer;
  receiveKey: Buffer;
  /** Largest message accepted per lane. */
  limits: LaneLimits;
  /** Bytes that may wait to be sent before the other side is given up as too slow. */
  maxQueuedBytes: number;
  onMessage(lane: Lane, message: Buffer): void;
  /** Any authentic data arrived, even part of a message. */
  onActivity(): void;
  onClose(): void;
}

interface Outgoing {
  payload: Buffer;
  key: string | null;
  offset: number;
}

function nonceFor(counter: bigint): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(counter, 4);
  return nonce;
}

/**
 * Length-prefixed AES-256-GCM frames over a connected socket. Each direction has its own key and a
 * counter, so a frame that is changed, repeated, dropped or reordered fails to decrypt and ends the channel.
 */
export class SecureChannel {
  private readonly queues: Record<Lane, Outgoing[]> = { 0: [], 1: [], 2: [] };
  private readonly parts: Record<Lane, { chunks: Buffer[]; bytes: number }> = {
    0: { chunks: [], bytes: 0 }, 1: { chunks: [], bytes: 0 }, 2: { chunks: [], bytes: 0 },
  };
  private readonly flushWaiters: (() => void)[] = [];
  private incoming: Buffer[] = [];
  private incomingBytes = 0;
  private queuedBytes = 0;
  private sent = 0n;
  private received = 0n;
  private blocked = false;
  private closed = false;
  private limits: LaneLimits;
  private maxQueuedBytes: number;

  constructor(private readonly options: SecureChannelOptions) {
    this.limits = options.limits;
    this.maxQueuedBytes = options.maxQueuedBytes;
    const { socket } = options;
    socket.on('data', this.receive);
    socket.on('drain', this.unblock);
    socket.on('error', this.destroy);
    socket.on('end', this.destroy);
    socket.on('close', this.destroy);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  setLimits(limits: LaneLimits, maxQueuedBytes: number): void {
    this.limits = limits;
    this.maxQueuedBytes = maxQueuedBytes;
  }

  /** Bytes that arrived together with the upgrade. Call once the owner is ready for messages. */
  start(head: Uint8Array): void {
    if (head.byteLength > 0) this.receive(Buffer.from(head));
    this.options.socket.resume();
  }

  /** A message with a `key` replaces an earlier one with that key that has not started sending. */
  send(lane: Lane, message: string | Uint8Array, key: string | null = null): void {
    if (this.closed) return;
    const payload = typeof message === 'string' ? Buffer.from(message, 'utf8')
      : Buffer.from(message.buffer, message.byteOffset, message.byteLength);
    const queue = this.queues[lane];
    const waiting = key === null ? undefined : queue.find((entry) => entry.key === key && entry.offset === 0);
    this.queuedBytes += payload.length - (waiting?.payload.length ?? 0);
    if (waiting) waiting.payload = payload;
    else queue.push({ payload, key, offset: 0 });
    if (this.queuedBytes > this.maxQueuedBytes) {
      this.destroy();
      return;
    }
    this.pump();
  }

  /** Settles when everything queued has been handed to the network, or the channel is gone. */
  flush(): Promise<void> {
    if (this.closed || (this.queuedBytes === 0 && !this.blocked && this.idle())) return Promise.resolve();
    return new Promise((resolve) => this.flushWaiters.push(resolve));
  }

  /** Closes once everything queued has been delivered, or when that takes too long. */
  async finish(): Promise<void> {
    if (this.closed) return;
    const { socket } = this.options;
    const timer = setTimeout(this.destroy, FINISH_MS);
    await this.flush();
    if (!this.closed) {
      await new Promise<void>((resolve) => {
        socket.once('close', () => resolve());
        socket.end();
      });
    }
    clearTimeout(timer);
  }

  readonly destroy = (): void => {
    if (this.closed) return;
    this.closed = true;
    for (const lane of LANES) {
      this.queues[lane].length = 0;
      this.parts[lane] = { chunks: [], bytes: 0 };
    }
    this.incoming = [];
    this.options.socket.destroy();
    this.settleFlush();
    this.options.onClose();
  };

  private idle(): boolean {
    return LANES.every((lane) => this.queues[lane].length === 0);
  }

  private settleFlush(): void {
    for (const resolve of this.flushWaiters.splice(0)) resolve();
  }

  private readonly unblock = (): void => {
    this.blocked = false;
    this.pump();
  };

  private pump(): void {
    while (!this.blocked && !this.closed) {
      const lane = LANES.find((candidate) => this.queues[candidate].length > 0);
      if (lane === undefined) break;
      const queue = this.queues[lane];
      const entry = queue[0]!;
      const end = Math.min(entry.offset + FRAGMENT_BYTES, entry.payload.length);
      const final = end === entry.payload.length;
      const fragment = entry.payload.subarray(entry.offset, end);
      this.queuedBytes -= fragment.length;
      entry.offset = end;
      if (final) queue.shift();
      this.blocked = !this.options.socket.write(this.seal(lane, final, fragment));
    }
    if (!this.blocked && this.idle()) this.settleFlush();
  }

  private seal(lane: Lane, final: boolean, fragment: Buffer): Buffer {
    const bodyBytes = HEADER_BYTES + fragment.length;
    const frame = Buffer.allocUnsafe(LENGTH_BYTES + bodyBytes + TAG_BYTES);
    frame.writeUInt32BE(bodyBytes + TAG_BYTES, 0);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.options.sendKey, nonceFor(this.sent));
    this.sent += 1n;
    cipher.setAAD(frame.subarray(0, LENGTH_BYTES));
    cipher.update(Buffer.from([lane, final ? 1 : 0])).copy(frame, LENGTH_BYTES);
    cipher.update(fragment).copy(frame, LENGTH_BYTES + HEADER_BYTES);
    cipher.final();
    cipher.getAuthTag().copy(frame, LENGTH_BYTES + bodyBytes);
    return frame;
  }

  private readonly receive = (chunk: Buffer): void => {
    if (this.closed) return;
    this.incoming.push(chunk);
    this.incomingBytes += chunk.length;
    while (!this.closed && this.incomingBytes >= LENGTH_BYTES) {
      if (this.incoming[0]!.length < LENGTH_BYTES) this.incoming = [Buffer.concat(this.incoming)];
      const length = this.incoming[0]!.readUInt32BE(0);
      if (length < HEADER_BYTES + TAG_BYTES || length > MAX_FRAME_BYTES) {
        this.destroy();
        return;
      }
      if (this.incomingBytes < LENGTH_BYTES + length) return;
      const bytes = this.incoming.length === 1 ? this.incoming[0]! : Buffer.concat(this.incoming);
      const rest = bytes.subarray(LENGTH_BYTES + length);
      this.incoming = rest.length > 0 ? [rest] : [];
      this.incomingBytes = rest.length;
      this.open(bytes.subarray(0, LENGTH_BYTES), bytes.subarray(LENGTH_BYTES, LENGTH_BYTES + length));
    }
  };

  private open(header: Buffer, frame: Buffer): void {
    let body: Buffer;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.options.receiveKey, nonceFor(this.received));
      this.received += 1n;
      decipher.setAAD(header);
      decipher.setAuthTag(frame.subarray(frame.length - TAG_BYTES));
      body = Buffer.concat([decipher.update(frame.subarray(0, frame.length - TAG_BYTES)), decipher.final()]);
    } catch {
      this.destroy();
      return;
    }
    this.options.onActivity();
    const lane = body[0] as Lane;
    if (!LANES.includes(lane)) {
      this.destroy();
      return;
    }
    // `pump` never sends one. It adds nothing to the size limits, so any number of them would be kept.
    if (body.length === HEADER_BYTES && body[1] !== 1) {
      this.destroy();
      return;
    }
    const part = this.parts[lane];
    part.chunks.push(body.subarray(HEADER_BYTES));
    part.bytes += body.length - HEADER_BYTES;
    if (part.bytes > this.limits[lane]) {
      this.destroy();
      return;
    }
    if (body[1] !== 1) return;
    this.parts[lane] = { chunks: [], bytes: 0 };
    const message = part.chunks.length === 1 ? part.chunks[0]! : part.bytes === 0 ? EMPTY : Buffer.concat(part.chunks, part.bytes);
    this.options.onMessage(lane, message);
  }
}
