import type { EnsureMediaDerivativeResult, MediaDerivativeProgress, SnapshotPatch } from '@lumacast/protocol';
import {
  MAX_BACKGROUND_ADMISSIONS,
  MAX_BATCH_TRACKING,
  MAX_CONCURRENT_DERIVATIVES,
  MAX_FOREGROUND_PENDING,
} from './constants';
import type { BackgroundBatch, BackgroundResultKind, DerivativeJob } from './types';

export function ensureJobKey(assetId: string): string {
  return `ensure:${assetId}`;
}

export function uploadJobKey(generationToken: string): string {
  return `upload:${generationToken}`;
}

/** Two-priority job queue with bounded concurrency, background admission control and batch progress tracking. */
export class DerivativeScheduler {
  #runEnsure: (assetId: string) => Promise<EnsureMediaDerivativeResult>;
  #activeCount = 0;
  #paused = false;
  #idleWaiters: Array<() => void> = [];
  #interactiveQueue: DerivativeJob[] = [];
  #backgroundJobQueue: DerivativeJob[] = [];
  #jobsByKey = new Map<string, Promise<EnsureMediaDerivativeResult>>();
  #interactiveJobKeys = new Set<string>();
  #backgroundEnsureJobKeys = new Set<string>();
  #progressListeners = new Set<(progress: MediaDerivativeProgress) => void>();
  #backgroundBatches: BackgroundBatch[] = [];
  #backgroundBatchIdsByAssetId = new Map<string, Set<number>>();
  #backgroundQueue: string[] = [];
  #backgroundQueuedIds = new Set<string>();
  #nextBackgroundBatchId = 1;

  constructor(runEnsure: (assetId: string) => Promise<EnsureMediaDerivativeResult>) {
    this.#runEnsure = runEnsure;
  }

  onProgress(listener: (progress: MediaDerivativeProgress) => void): () => void {
    this.#progressListeners.add(listener);
    listener(this.progressSnapshot());
    return () => {
      this.#progressListeners.delete(listener);
    };
  }

  /**
   * Resolves once nothing is running. Work still queued is dropped, because it
   * belongs to a project that is being closed; work asked for from now on waits
   * for `resume`.
   */
  pause(): Promise<void> {
    this.#paused = true;
    const dropped = [...this.#interactiveQueue.splice(0), ...this.#backgroundJobQueue.splice(0)];
    const waitingIds = this.#backgroundQueue.splice(0);
    this.#backgroundQueuedIds.clear();
    for (const assetId of waitingIds) this.completeBackgroundAsset(assetId, 'failed');
    for (const job of dropped) {
      this.completeBackgroundAsset(job.assetId, 'failed');
      job.resolve({ assetId: job.assetId, status: 'failed' });
    }
    this.emitProgress();
    if (this.#activeCount === 0) return Promise.resolve();
    return new Promise((resolve) => this.#idleWaiters.push(resolve));
  }

  resume(): void {
    this.#paused = false;
    this.pumpWorkQueue();
    this.pumpBackgroundAdmissions();
  }

  scheduleBatch(assetIds: readonly string[]): void {
    const ids = [...new Set(assetIds.filter((id) => typeof id === 'string' && id.length > 0))];
    if (ids.length === 0) return;
    const batchId = this.#nextBackgroundBatchId++;
    this.#backgroundBatches.push({
      id: batchId,
      ids: [...ids],
      total: ids.length,
      completed: 0,
      failed: 0,
    });
    for (const assetId of ids) {
      let batchIds = this.#backgroundBatchIdsByAssetId.get(assetId);
      if (!batchIds) {
        batchIds = new Set<number>();
        this.#backgroundBatchIdsByAssetId.set(assetId, batchIds);
      }
      batchIds.add(batchId);
      if (!this.#backgroundQueuedIds.has(assetId) && !this.hasPendingEnsureJob(assetId)) {
        this.#backgroundQueuedIds.add(assetId);
        this.#backgroundQueue.push(assetId);
      }
    }
    this.trimBackgroundBatchHistory();
    this.emitProgress();
    this.pumpBackgroundAdmissions();
  }

  hasPendingEnsureJob(assetId: string): boolean {
    return this.#jobsByKey.has(ensureJobKey(assetId));
  }

  enqueueEnsure(assetId: string, priority: 'interactive' | 'background'): Promise<EnsureMediaDerivativeResult> {
    const jobKey = ensureJobKey(assetId);
    const existing = this.#jobsByKey.get(jobKey);
    if (existing) {
      if (priority === 'interactive') this.promotePendingEnsureJob(jobKey);
      return existing;
    }
    return priority === 'interactive'
      ? this.enqueueInteractiveJob(jobKey, assetId, () => this.#runEnsure(assetId))
      : this.enqueueBackgroundEnsureJob(jobKey, assetId, () => this.#runEnsure(assetId));
  }

  enqueueInteractiveJob(
    jobKey: string,
    assetId: string,
    runner: () => Promise<EnsureMediaDerivativeResult>,
  ): Promise<EnsureMediaDerivativeResult> {
    const existing = this.#jobsByKey.get(jobKey);
    if (existing) return existing;
    if (this.#interactiveJobKeys.size >= MAX_FOREGROUND_PENDING) {
      return Promise.resolve({ assetId, status: 'failed' });
    }
    return this.enqueueJob(jobKey, assetId, 'interactive', runner);
  }

  private enqueueBackgroundEnsureJob(
    jobKey: string,
    assetId: string,
    runner: () => Promise<EnsureMediaDerivativeResult>,
  ): Promise<EnsureMediaDerivativeResult> {
    return this.enqueueJob(jobKey, assetId, 'background', runner);
  }

  private enqueueJob(
    jobKey: string,
    assetId: string,
    priority: 'interactive' | 'background',
    runner: () => Promise<EnsureMediaDerivativeResult>,
  ): Promise<EnsureMediaDerivativeResult> {
    const promise = new Promise<EnsureMediaDerivativeResult>((resolve, reject) => {
      const job: DerivativeJob = { jobKey, assetId, priority, runner, resolve, reject };
      if (priority === 'interactive') this.#interactiveQueue.push(job);
      else this.#backgroundJobQueue.push(job);
      this.emitProgress();
      this.pumpWorkQueue();
    }).finally(() => {
      if (this.#jobsByKey.get(jobKey) === promise) {
        this.#jobsByKey.delete(jobKey);
        this.#interactiveJobKeys.delete(jobKey);
        this.#backgroundEnsureJobKeys.delete(jobKey);
      }
      this.emitProgress();
      this.pumpBackgroundAdmissions();
    });

    this.#jobsByKey.set(jobKey, promise);
    if (priority === 'interactive') this.#interactiveJobKeys.add(jobKey);
    else this.#backgroundEnsureJobKeys.add(jobKey);
    return promise;
  }

  private promotePendingEnsureJob(jobKey: string): void {
    const index = this.#backgroundJobQueue.findIndex((job) => job.jobKey === jobKey);
    if (index < 0) return;
    const [job] = this.#backgroundJobQueue.splice(index, 1);
    this.#backgroundEnsureJobKeys.delete(jobKey);
    this.#interactiveJobKeys.add(jobKey);
    job.priority = 'interactive';
    this.#interactiveQueue.push(job);
    this.emitProgress();
  }

  dequeueBackgroundAsset(assetId: string): void {
    if (!this.#backgroundQueuedIds.delete(assetId)) return;
    this.#backgroundQueue = this.#backgroundQueue.filter((queuedAssetId) => queuedAssetId !== assetId);
  }

  completeBackgroundAsset(assetId: string, kind: BackgroundResultKind): void {
    const batchIds = this.#backgroundBatchIdsByAssetId.get(assetId);
    if (!batchIds) return;
    for (const batchId of batchIds) {
      const batch = this.#backgroundBatches.find((candidate) => candidate.id === batchId);
      if (!batch) continue;
      if (kind === 'ready') batch.completed += 1;
      else batch.failed += 1;
    }
    this.#backgroundBatchIdsByAssetId.delete(assetId);
    this.trimBackgroundBatchHistory();
  }

  private trimBackgroundBatchHistory(): void {
    const activeBatchIds = new Set<number>();
    for (const ids of this.#backgroundBatchIdsByAssetId.values()) {
      for (const id of ids) activeBatchIds.add(id);
    }
    const retainedActive = this.#backgroundBatches.filter((batch) => activeBatchIds.has(batch.id));
    const retainedComplete = this.#backgroundBatches
      .filter((batch) => !activeBatchIds.has(batch.id))
      .slice(-MAX_BATCH_TRACKING);
    this.#backgroundBatches = [...retainedActive, ...retainedComplete];
  }

  private pumpWorkQueue(): void {
    while (!this.#paused && this.#activeCount < MAX_CONCURRENT_DERIVATIVES) {
      const next = this.#interactiveQueue.shift() ?? this.#backgroundJobQueue.shift();
      if (!next) return;
      this.#activeCount += 1;
      this.emitProgress();
      void next.runner()
        .then((result) => {
          this.completeBackgroundAsset(next.assetId, result.status === 'ready' ? 'ready' : 'failed');
          if (next.priority === 'background' && result.status === 'ready' && result.patch) {
            this.emitProgress(result.patch);
          }
          next.resolve(result);
        }, (error) => {
          this.completeBackgroundAsset(next.assetId, 'failed');
          next.reject(error);
        })
        .finally(() => {
          this.#activeCount = Math.max(0, this.#activeCount - 1);
          if (this.#activeCount === 0) for (const resolve of this.#idleWaiters.splice(0)) resolve();
          this.emitProgress();
          this.pumpWorkQueue();
          this.pumpBackgroundAdmissions();
        });
    }
  }

  private pumpBackgroundAdmissions(): void {
    while (!this.#paused && this.#backgroundEnsureJobKeys.size < MAX_BACKGROUND_ADMISSIONS) {
      const assetId = this.#backgroundQueue.shift();
      if (!assetId) return;
      this.#backgroundQueuedIds.delete(assetId);
      void this.enqueueEnsure(assetId, 'background').catch((error) => {
        console.error('[MediaDerivativeService] Background derivative scheduling failed:', error);
      });
      this.emitProgress();
    }
  }

  private progressSnapshot(): MediaDerivativeProgress {
    const total = this.#backgroundBatches.reduce((sum, batch) => sum + batch.total, 0);
    const completed = this.#backgroundBatches.reduce((sum, batch) => sum + batch.completed, 0);
    const failed = this.#backgroundBatches.reduce((sum, batch) => sum + batch.failed, 0);
    const queued = this.#interactiveQueue.length + this.#backgroundJobQueue.length + this.#backgroundQueue.length;
    const processed = completed + failed;
    const statusText = total > 0 && processed < total
      ? `Generating media thumbnails ${processed}/${total}`
      : null;
    return {
      active: this.#activeCount,
      queued,
      completed,
      total,
      failed,
      statusText,
    };
  }

  emitProgress(patch?: SnapshotPatch): void {
    const progress = patch ? { ...this.progressSnapshot(), patch } : this.progressSnapshot();
    for (const listener of this.#progressListeners) listener(progress);
  }
}
