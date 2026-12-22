import { describe, expect, it, vi } from 'vitest';
import type { EnsureMediaDerivativeResult, MediaDerivativeProgress } from '@lumacast/protocol';
import { DerivativeScheduler, ensureJobKey, uploadJobKey } from '../../../apps/cast/main/media-derivatives/derivative-scheduler';
import {
  MAX_BACKGROUND_ADMISSIONS, MAX_BATCH_TRACKING, MAX_CONCURRENT_DERIVATIVES, MAX_FOREGROUND_PENDING,
} from '../../../apps/cast/main/media-derivatives/constants';

function deferredResult(assetId: string) {
  let resolve!: (result: EnsureMediaDerivativeResult) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<EnsureMediaDerivativeResult>((yes, no) => { resolve = yes; reject = no; });
  return { promise, finish: (result: EnsureMediaDerivativeResult) => resolve(result), ready: () => resolve({ assetId, status: 'ready' }), fail: () => reject(new Error('decode failed')) };
}

async function drain() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('derivative scheduling', () => {
  it('pauses once running work is done, drops the rest, and holds new work until it resumes', async () => {
    const jobs = new Map<string, ReturnType<typeof deferredResult>>();
    const scheduler = new DerivativeScheduler((id) => {
      const job = deferredResult(id);
      jobs.set(id, job);
      return job.promise;
    });
    const progress: MediaDerivativeProgress[] = [];
    scheduler.onProgress((event) => progress.push(event));
    scheduler.scheduleBatch(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    const asked = scheduler.enqueueEnsure('h', 'interactive');
    let paused = false;
    const pausing = scheduler.pause().then(() => { paused = true; });
    await expect(asked).resolves.toEqual({ assetId: 'h', status: 'failed' });
    jobs.get('a')!.ready();
    jobs.get('b')!.fail();
    await drain();
    expect(paused).toBe(false);
    jobs.get('c')!.ready();
    await pausing;
    expect([...jobs.keys()]).toEqual(['a', 'b', 'c']);
    expect(progress.at(-1)).toMatchObject({ active: 0, queued: 0, statusText: null });

    scheduler.scheduleBatch(['d']);
    const later = scheduler.enqueueEnsure('i', 'interactive');
    await drain();
    expect(jobs.has('d') || jobs.has('i')).toBe(false);
    scheduler.resume();
    await drain();
    expect(jobs.has('d') && jobs.has('i')).toBe(true);
    jobs.get('d')!.ready();
    jobs.get('i')!.ready();
    await expect(later).resolves.toMatchObject({ status: 'ready' });
    await expect(scheduler.pause()).resolves.toBeUndefined();
  });

  it('deduplicates work, promotes queued background jobs and preserves priority', async () => {
    const jobs = new Map<string, ReturnType<typeof deferredResult>>();
    const started: string[] = [];
    const scheduler = new DerivativeScheduler((id) => {
      started.push(id);
      const job = deferredResult(id);
      jobs.set(id, job);
      return job.promise;
    });
    const progress: MediaDerivativeProgress[] = [];
    const stop = scheduler.onProgress((event) => progress.push(event));
    expect(progress[0]).toMatchObject({ active: 0, queued: 0, total: 0, statusText: null });
    expect(ensureJobKey('a')).toBe('ensure:a');
    expect(uploadJobKey('token')).toBe('upload:token');

    scheduler.scheduleBatch(['a', 'b', 'c', 'd', 'e', 'd', '']);
    expect(started).toEqual(['a', 'b', 'c']);
    expect(scheduler.hasPendingEnsureJob('d')).toBe(true);
    const promoted = scheduler.enqueueEnsure('d', 'interactive');
    expect(scheduler.enqueueEnsure('d', 'interactive')).toBe(promoted);
    const interactive = scheduler.enqueueEnsure('f', 'interactive');
    scheduler.scheduleBatch(['d', 'e']);
    expect(progress.at(-1)).toMatchObject({ total: 7, statusText: 'Generating media thumbnails 0/7' });
    jobs.get('a')!.ready();
    await drain();
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    jobs.get('b')!.ready();
    await drain();
    expect(started).toEqual(['a', 'b', 'c', 'd', 'f']);
    jobs.get('c')!.ready();
    await drain();
    expect(started.at(-1)).toBe('e');
    for (const id of ['d', 'e', 'f']) jobs.get(id)!.ready();
    await Promise.all([promoted, interactive]);
    await drain();
    expect(progress.at(-1)).toMatchObject({ active: 0, queued: 0, completed: 7, failed: 0, total: 7, statusText: null });
    expect(scheduler.hasPendingEnsureJob('d')).toBe(false);
    stop();
    const count = progress.length;
    scheduler.emitProgress();
    expect(progress).toHaveLength(count);
  });

  it('tracks a batch that joins an already-running interactive job', async () => {
    const job = deferredResult('asset');
    const run = vi.fn(() => job.promise);
    const scheduler = new DerivativeScheduler(run);
    const events: MediaDerivativeProgress[] = [];
    scheduler.onProgress((event) => events.push(event));
    const interactive = scheduler.enqueueEnsure('asset', 'interactive');
    scheduler.scheduleBatch(['asset']);
    expect(scheduler.enqueueEnsure('asset', 'interactive')).toBe(interactive);
    job.ready();
    await interactive;
    await drain();
    expect(run).toHaveBeenCalledOnce();
    expect(events.at(-1)).toMatchObject({ completed: 1, failed: 0, total: 1, active: 0 });
  });

  it('reports failed jobs, continues after rejection and publishes background patches', async () => {
    const jobs = new Map<string, ReturnType<typeof deferredResult>>();
    const scheduler = new DerivativeScheduler((id) => {
      const job = deferredResult(id);
      jobs.set(id, job);
      return job.promise;
    });
    const events: MediaDerivativeProgress[] = [];
    scheduler.onProgress((event) => events.push(event));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      scheduler.scheduleBatch(['bad', 'missing', 'good']);
      jobs.get('bad')!.fail();
      const patch = { version: 1, upserts: {}, deletes: {} };
      // A resolved missing result is also counted as a failure.
      jobs.get('missing')!.finish({ assetId: 'missing', status: 'missing' });
      jobs.get('good')!.finish({ assetId: 'good', status: 'ready', patch });
      await drain();
      expect(events.some((event) => event.patch === patch)).toBe(true);
      expect(events.at(-1)).toMatchObject({ active: 0, queued: 0, completed: 1, failed: 2, total: 3 });
      expect(log).toHaveBeenCalledOnce();
      await expect(scheduler.enqueueInteractiveJob('upload:x', 'x', async () => { throw new Error('failed upload'); }))
        .rejects.toThrow('failed upload');
    } finally {
      log.mockRestore();
    }
  });

  it('bounds admissions and foreground work and retains only recent completed batches', async () => {
    const waiting: ReturnType<typeof deferredResult>[] = [];
    const scheduler = new DerivativeScheduler((id) => {
      const job = deferredResult(id);
      waiting.push(job);
      return job.promise;
    });
    let snapshot: MediaDerivativeProgress | undefined;
    scheduler.onProgress((event) => { snapshot = event; });
    const ids = Array.from({ length: MAX_BACKGROUND_ADMISSIONS + 3 }, (_, index) => `bg-${index}`);
    scheduler.scheduleBatch(ids);
    expect(waiting).toHaveLength(MAX_CONCURRENT_DERIVATIVES);
    expect(snapshot).toMatchObject({ active: MAX_CONCURRENT_DERIVATIVES, queued: ids.length - MAX_CONCURRENT_DERIVATIVES });
    scheduler.dequeueBackgroundAsset(ids.at(-1)!);
    scheduler.completeBackgroundAsset(ids.at(-1)!, 'failed');
    const foreground = Array.from({ length: MAX_FOREGROUND_PENDING }, (_, index) => scheduler.enqueueEnsure(`fg-${index}`, 'interactive'));
    await expect(scheduler.enqueueEnsure('overflow', 'interactive')).resolves.toEqual({ assetId: 'overflow', status: 'failed' });
    // Settle jobs in waves as the scheduler admits additional work.
    for (let cursor = 0; cursor < waiting.length;) {
      const wave = waiting.slice(cursor);
      cursor += wave.length;
      wave.forEach((job) => job.ready());
      await drain();
    }
    await Promise.all(foreground);
    expect(snapshot).toMatchObject({ active: 0, queued: 0, completed: ids.length - 1, failed: 1 });
    const history = new DerivativeScheduler(async (assetId) => ({ assetId, status: 'ready' }));
    history.onProgress((event) => { snapshot = event; });
    for (let i = 0; i < MAX_BATCH_TRACKING + 2; i += 1) {
      history.scheduleBatch([`later-${i}`]);
      await drain();
    }
    expect(snapshot).toMatchObject({ total: MAX_BATCH_TRACKING, completed: MAX_BATCH_TRACKING, failed: 0 });
    scheduler.scheduleBatch([]);
    scheduler.dequeueBackgroundAsset('absent');
    scheduler.completeBackgroundAsset('absent', 'ready');
  });
});
