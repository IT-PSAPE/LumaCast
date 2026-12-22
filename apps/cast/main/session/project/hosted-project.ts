import type { AppSnapshot, SessionLiveState, SessionProjectChange, SnapshotPatch } from '@lumacast/protocol';
import { SNAPSHOT_TABLE_KEYS, isSnapshotPatch } from '@lumacast/protocol';
import type { PersistenceMethodName, PersistenceServiceLike } from '../../persistence/persistence-protocol';
import type { SessionProjectPosition, SessionWriteResult } from '../ports';
import { assertLiveEditAllowed } from './live-guard';
import { isWriteOperation, type PersistenceWriteOperation } from './operations';
import { SessionSources } from './wire-sources';

export const ALREADY_OPEN = 'A session is already open.';
export const LEAVE_TO_RESTORE = 'Leave the session before restoring a project.';

/** What a repository method gets routed to. */
export interface ActiveProject {
  readonly base: PersistenceServiceLike;
  call(operation: PersistenceMethodName, args: unknown[]): Promise<unknown>;
}

export function callRepository(base: PersistenceServiceLike, operation: PersistenceMethodName, args: unknown[]): Promise<unknown> {
  return (base[operation] as (...args: unknown[]) => Promise<unknown>)(...args);
}

function hasRows({ upserts, deletes }: SnapshotPatch): boolean {
  return SNAPSHOT_TABLE_KEYS.some((key) => upserts[key]?.length || deletes[key]?.length);
}

/** The patch in a write's result: the result itself, or next to what else it answers with. */
export function stampResult(result: unknown, version: number): { patch: SnapshotPatch; result: unknown } | null {
  if (isSnapshotPatch(result)) {
    const patch = { ...result, version };
    return { patch, result: patch };
  }
  const nested = (result as { patch?: unknown } | null)?.patch;
  if (!isSnapshotPatch(nested)) return null;
  const patch = { ...nested, version };
  return { patch, result: { ...(result as object), patch } };
}

export interface LiveGuard {
  live: SessionLiveState | null;
  selfOwnsShow: boolean;
}

/**
 * The project of record, on the hosting machine. The database answers one call after another, so
 * numbering each committed write as its answer arrives gives the order they were committed in, and
 * a snapshot answered between two writes stands exactly between their numbers.
 */
export class HostedProject implements ActiveProject {
  readonly sources = new SessionSources();
  guard: LiveGuard = { live: null, selfOwnsShow: true };
  #epoch: number;
  #seq: number;

  constructor(
    readonly base: PersistenceServiceLike,
    epoch: number,
    seq: number,
    private readonly emit: (change: SessionProjectChange) => void,
  ) {
    this.#epoch = epoch;
    this.#seq = seq;
  }

  get epoch(): number {
    return this.#epoch;
  }

  /**
   * Goes on as the host of a later epoch, from the same position. A write already under way
   * is numbered when its answer comes, so it belongs to whichever epoch that is.
   */
  hostAgain(epoch: number): void {
    if (epoch <= this.#epoch) throw new Error(ALREADY_OPEN);
    this.#epoch = epoch;
  }

  get position(): SessionProjectPosition {
    return { epoch: this.epoch, seq: this.#seq };
  }

  async call(operation: PersistenceMethodName, args: unknown[]): Promise<unknown> {
    if (!isWriteOperation(operation)) return callRepository(this.base, operation, args);
    return (await this.write(operation, args, this.guard.selfOwnsShow)).result;
  }

  async write(operation: PersistenceWriteOperation, args: unknown[], ownsShow: boolean): Promise<SessionWriteResult> {
    if (operation === 'restoreProjectBackup') throw new Error(LEAVE_TO_RESTORE);
    if (!ownsShow) await assertLiveEditAllowed(this.guard.live, operation, args, this.base);
    return callRepository(this.base, operation, args).then((result) => this.#record(operation, result));
  }

  exportSnapshot(): Promise<SessionProjectPosition & { snapshot: AppSnapshot }> {
    return this.base.getSnapshot().then((snapshot) => ({ ...this.position, snapshot: this.sources.toWire(snapshot) }));
  }

  #record(operation: PersistenceWriteOperation, result: unknown): SessionWriteResult {
    if (result === null || result === undefined) return { seq: null, result };
    if (operation === 'restoreFromSnapshot') {
      const seq = this.#next();
      this.emit({ epoch: this.epoch, seq, kind: 'reset', snapshot: this.sources.toWire(result as AppSnapshot) });
      return { seq, result };
    }
    const changed = stampResult(result, this.#seq);
    if (!changed) throw new Error(`${operation} did not say what it changed`);
    if (!hasRows(changed.patch)) return { seq: null, result: changed.result };
    const seq = this.#next();
    const stamped = stampResult(result, seq)!;
    this.emit({ epoch: this.epoch, seq, kind: 'patch', patch: this.sources.toWire(stamped.patch) });
    return { seq, result: stamped.result };
  }

  #next(): number {
    this.#seq += 1;
    return this.#seq;
  }
}
