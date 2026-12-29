import type { Duplex } from 'node:stream';
import type { ChannelKeys } from './identity';
import { LANE, SecureChannel, type Lane, type LaneLimits } from './secure-channel';

const KIB = 1024;
const MIB = 1024 * KIB;

/** Before the other side has proved who it is, or been let in. */
export const STRANGER_LIMITS: LaneLimits = { 0: 4 * KIB, 1: 0, 2: 0 };
export const MEMBER_LIMITS: LaneLimits = { 0: 256 * KIB, 1: 64 * MIB, 2: 0 };
/** What a member accepts from its host: whole projects and pictures. */
export const HOST_LIMITS: LaneLimits = { 0: 8 * MIB, 1: 384 * MIB, 2: MIB };
export const MAX_QUEUED_BYTES = 512 * MIB;
/** A stranger is sent small answers only. One that asks and never reads them is let go. */
export const STRANGER_QUEUED_BYTES = 64 * KIB;

export interface LinkHandlers {
  message(lane: Lane, bytes: Buffer): void;
  closed(): void;
}

/** One encrypted connection between the host and a member, seen from either end. */
export class Link {
  readonly channel: SecureChannel;
  lastHeardAt: number;
  /** False after this machine was held up, until the other side shows that it is still there. */
  isHeard = true;
  /** Replaced as the other side goes from stranger to member. */
  handlers: LinkHandlers;

  constructor(
    source: { socket: Duplex; keys: ChannelKeys; side: 'dialer' | 'listener'; limits: LaneLimits; maxQueuedBytes?: number },
    private readonly now: () => number,
    handlers: LinkHandlers,
  ) {
    const { socket, keys, side, limits, maxQueuedBytes = MAX_QUEUED_BYTES } = source;
    this.handlers = handlers;
    this.lastHeardAt = now();
    if ('setTimeout' in socket && typeof socket.setTimeout === 'function') socket.setTimeout(0);
    if ('setNoDelay' in socket && typeof socket.setNoDelay === 'function') socket.setNoDelay(true);
    this.channel = new SecureChannel({
      socket,
      sendKey: side === 'dialer' ? keys.dialer : keys.listener,
      receiveKey: side === 'dialer' ? keys.listener : keys.dialer,
      limits,
      maxQueuedBytes,
      onActivity: () => {
        this.lastHeardAt = this.now();
        this.isHeard = true;
      },
      onMessage: (lane, bytes) => {
        try {
          this.handlers.message(lane, bytes);
        } catch (error) {
          console.warn('[Session] Closed a connection that sent something unreadable:', error);
          this.channel.destroy();
        }
      },
      onClose: () => this.handlers.closed(),
    });
  }

  control(message: object, key: string | null = null): void {
    this.channel.send(LANE.control, JSON.stringify(message), key);
  }

  project(message: object | Buffer): void {
    this.channel.send(LANE.project, Buffer.isBuffer(message) ? message : JSON.stringify(message));
  }
}

/**
 * Calls back at a steady pace. `stalled` is true when this machine itself was held up (asleep, or busy),
 * in which case nothing it has not heard since then says anything about the other side.
 */
export function startTicking(
  clock: { now(): number; setTimeout(callback: () => void, ms: number): unknown; clearTimeout(handle: unknown): void },
  intervalMs: number,
  tick: (now: number, stalled: boolean) => void,
): () => void {
  let last = clock.now();
  let handle: unknown;
  let stopped = false;
  const run = () => {
    const now = clock.now();
    const stalled = now - last > intervalMs * 2;
    last = now;
    tick(now, stalled);
    if (!stopped) handle = clock.setTimeout(run, intervalMs);
  };
  handle = clock.setTimeout(run, intervalMs);
  return () => {
    stopped = true;
    clock.clearTimeout(handle);
  };
}
