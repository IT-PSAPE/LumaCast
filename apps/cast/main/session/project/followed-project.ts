import type { AppSnapshot, SessionProjectChange } from '@lumacast/protocol';
import { SESSION_REFUSALS, decodeAppSnapshotShape, decodeSnapshotPatchShape } from '@lumacast/protocol';
import { buildMediaDerivativePatchReconcilePlan, type MediaDerivativePatchReconcilePlan } from '../../ipc/media-reconcile';
import { mediaLibraryFileName } from '../../media-source-path';
import type { PersistenceMethodName, PersistenceServiceLike } from '../../persistence/persistence-protocol';
import type { SessionNetworkPort, SessionProjectPosition } from '../ports';
import { LEAVE_TO_RESTORE, callRepository, stampResult, type ActiveProject } from './hosted-project';
import { isWriteOperation, type PersistenceWriteOperation } from './operations';
import { SessionSources, assertPortableSources, libraryReferences } from './wire-sources';

const HOST_GONE = SESSION_REFUSALS.connectionLost;

export interface FollowedProjectOptions {
  /** This machine's copy of the host's project. */
  base: PersistenceServiceLike;
  position: SessionProjectPosition;
  snapshot: AppSnapshot;
  network: SessionNetworkPort;
  libraryFile(fileName: string): Promise<string | null>;
  onMediaChanged(plan: MediaDerivativePatchReconcilePlan): void;
}

/** What arrives from the host is checked like anything else from the network. */
export function checkSnapshot(snapshot: AppSnapshot): AppSnapshot {
  return assertPortableSources(decodeAppSnapshotShape(snapshot, { boundary: 'rpc', operation: 'sessionSnapshot', path: '' }));
}

/** The host's project on a machine that joined: reads come from the copy, writes are the host's to make. */
export class FollowedProject implements ActiveProject {
  readonly base: PersistenceServiceLike;
  readonly #options: FollowedProjectOptions;
  readonly #sources = new SessionSources();
  #position: SessionProjectPosition;
  /** Library files the host has been told about, so it needs no second copy. */
  #hostFiles: Set<string>;
  #changes: Promise<unknown> = Promise.resolve();
  #released = false;
  readonly #inFlight = new Set<(error: Error) => void>();
  readonly #waiting = new Set<{ seq: number; resolve: () => void }>();

  constructor(options: FollowedProjectOptions) {
    this.#options = options;
    this.base = options.base;
    this.#position = options.position;
    this.#hostFiles = libraryReferences('restoreFromSnapshot', [options.snapshot]);
  }

  get position(): SessionProjectPosition {
    return this.#position;
  }

  async call(operation: PersistenceMethodName, args: unknown[]): Promise<unknown> {
    if (!isWriteOperation(operation)) return callRepository(this.base, operation, args);
    // Dimensions and durations measured here say nothing the host does not measure itself.
    if (operation === 'updateMediaAssetMetadata') return null;
    if (operation === 'restoreFromSnapshot' || operation === 'restoreProjectBackup') throw new Error(LEAVE_TO_RESTORE);
    if (this.#released) throw new Error(HOST_GONE);
    return this.#untilReleased(this.#forward(operation, args));
  }

  applyChange(change: SessionProjectChange): Promise<void> {
    return this.#enqueue(() => this.#apply(change));
  }

  /** Starts over from a full copy: after a gap, or from the next host. */
  replace(position: SessionProjectPosition, snapshot: AppSnapshot): Promise<void> {
    if (position.epoch !== this.#position.epoch) this.release();
    return this.#enqueue(async () => {
      await this.base.restoreFromSnapshot(snapshot);
      this.#hostFiles = libraryReferences('restoreFromSnapshot', [snapshot]);
      this.#released = false;
      this.#moveTo(position);
    });
  }

  /** The host this machine followed is gone: nothing in flight can be confirmed any more. */
  release(): void {
    this.#released = true;
    for (const reject of [...this.#inFlight]) reject(new Error(HOST_GONE));
  }

  /** Library files the copy has named so far. One it no longer uses can still be among them. */
  namedFiles(): string[] {
    return [...this.#hostFiles].flatMap((source) => mediaLibraryFileName(source) ?? []);
  }

  /** Resolves once every change handed over so far is in the copy. */
  async settled(): Promise<void> {
    await this.#changes;
  }

  #enqueue(work: () => Promise<void>): Promise<void> {
    const run = this.#changes.then(work);
    this.#changes = run.catch(() => {});
    return run;
  }

  async #apply(change: SessionProjectChange): Promise<void> {
    const { epoch, seq } = this.#position;
    if (change.epoch !== epoch) throw new Error('This change belongs to another host.');
    if (change.seq <= seq) return;
    const position = { epoch, seq: change.seq };
    if (change.kind === 'reset') {
      const snapshot = checkSnapshot(change.snapshot);
      await this.base.restoreFromSnapshot(snapshot);
      this.#moveTo(position);
      for (const source of libraryReferences('restoreFromSnapshot', [snapshot])) this.#hostFiles.add(source);
      this.#options.onMediaChanged({ invalidateIds: [], scheduleIds: snapshot.mediaAssets.map((asset) => asset.id) });
      return;
    }
    if (change.seq !== seq + 1) throw new Error(`A change is missing: expected ${seq + 1}, got ${change.seq}.`);
    const patch = assertPortableSources(decodeSnapshotPatchShape(change.patch, { boundary: 'rpc', operation: 'sessionChange', path: '' }));
    const plan = await buildMediaDerivativePatchReconcilePlan(this.base, patch);
    await this.base.applyPatch(patch);
    this.#moveTo(position);
    for (const source of libraryReferences('applyPatch', [patch])) this.#hostFiles.add(source);
    this.#options.onMediaChanged(plan);
  }

  #moveTo(position: SessionProjectPosition): void {
    this.#position = position;
    for (const waiter of [...this.#waiting]) {
      if (waiter.seq > position.seq) continue;
      this.#waiting.delete(waiter);
      waiter.resolve();
    }
  }

  #untilApplied(seq: number): Promise<void> {
    if (seq <= this.#position.seq) return Promise.resolve();
    return new Promise((resolve) => this.#waiting.add({ seq, resolve }));
  }

  #untilReleased<T>(work: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.#inFlight.add(reject);
      work.then(resolve, reject).finally(() => this.#inFlight.delete(reject));
    });
  }

  async #forward(operation: PersistenceWriteOperation, args: unknown[]): Promise<unknown> {
    const wireArgs = this.#sources.argumentsToWire(operation, args);
    // JSON turns a trailing `undefined` into `null`, which is a different argument.
    while (wireArgs.length > 0 && wireArgs[wireArgs.length - 1] === undefined) wireArgs.pop();
    await this.#shareFiles(libraryReferences(operation, wireArgs));
    if (this.#released) throw new Error(HOST_GONE);

    const { seq, result } = await this.#options.network.write(operation, wireArgs);
    if (seq !== null) await this.#untilApplied(seq);
    if (result === null || result === undefined) return result;
    const stamped = stampResult(assertPortableSources(result), seq ?? this.#position.seq);
    if (!stamped) throw new Error(`The host did not say what ${operation} changed.`);
    if (operation !== 'finalizeImportBundle') return stamped.result;
    // The host leaves the whole project out of its answer; the copy already has it.
    return { ...(stamped.result as object), snapshot: await this.base.getSnapshot() };
  }

  /** The host has to hold a file before a write may refer to it. */
  async #shareFiles(sources: Iterable<string>): Promise<void> {
    for (const source of sources) {
      if (this.#hostFiles.has(source)) continue;
      const fileName = mediaLibraryFileName(source);
      const filePath = fileName ? await this.#options.libraryFile(fileName) : null;
      if (!fileName || !filePath) continue;
      await this.#options.network.uploadMedia(fileName, filePath);
      this.#hostFiles.add(source);
    }
  }
}
