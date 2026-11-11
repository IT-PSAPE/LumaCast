import { describe, expect, it, vi } from 'vitest';
import { createCloudStore, selectOperations, selectOverview } from '../../../../apps/cloud/renderer/store/cloud-store';
import { createMockApi } from '../../../../apps/cloud/renderer/mock-api';
import type { OperationSnapshot } from '../../../../apps/cloud/shared/desktop-api';

function op(overrides: Partial<OperationSnapshot> = {}): OperationSnapshot {
  return {
    id: 'op-1',
    app: 'cast',
    kind: 'install',
    version: '1.0.0',
    status: 'queued',
    progress: { transferred: 0, total: null, percent: null, bytesPerSecond: null },
    error: null,
    errorCode: null,
    verification: null,
    startedAt: '2026-10-01T00:00:00.000Z',
    finishedAt: null,
    ...overrides,
  };
}

function harness() {
  const api = createMockApi();
  const overview = new Set<() => void>();
  const operation = new Set<(o: OperationSnapshot) => void>();
  vi.spyOn(api, 'onOverview').mockImplementation((cb) => {
    overview.add(cb as () => void);
    return () => overview.delete(cb as () => void);
  });
  vi.spyOn(api, 'onOperation').mockImplementation((cb) => {
    operation.add(cb);
    return () => operation.delete(cb);
  });
  return { api, overview, operation, emit: (o: OperationSnapshot) => operation.forEach((l) => l(o)) };
}

describe('cloud store', () => {
  it('owns exactly one subscription per stream, opened once and closed on stop', () => {
    const h = harness();
    const store = createCloudStore(h.api);
    store.start();
    store.start();
    expect(h.overview.size).toBe(1);
    expect(h.operation.size).toBe(1);
    store.stop();
    expect(h.overview.size).toBe(0);
    expect(h.operation.size).toBe(0);
  });

  it('loads the overview and operations, and selectors read them', async () => {
    const h = harness();
    const store = createCloudStore(h.api);
    store.start();
    await vi.waitFor(() => expect(selectOverview(store.getSnapshot())).not.toBeNull());
    expect(store.getSnapshot().loading).toBe(false);
    expect(selectOperations(store.getSnapshot())).toEqual([]);
    store.stop();
  });

  it('notifies subscribers on a pushed operation, newest first, with a stable snapshot between changes', async () => {
    const h = harness();
    const store = createCloudStore(h.api);
    store.start();
    const listener = vi.fn();
    store.subscribe(listener);
    h.emit(op({ id: 'a', startedAt: '2026-10-01T00:00:00.000Z' }));
    h.emit(op({ id: 'b', startedAt: '2026-10-01T00:01:00.000Z' }));
    expect(selectOperations(store.getSnapshot()).map((o) => o.id)).toEqual(['b', 'a']);
    expect(listener).toHaveBeenCalled();
    expect(store.getSnapshot()).toBe(store.getSnapshot());
    store.stop();
  });

  it('a read reply does not overwrite an operation pushed while it was in flight', async () => {
    const h = harness();
    let resolveRead!: (value: OperationSnapshot[]) => void;
    vi.spyOn(h.api, 'operations').mockReturnValue(new Promise((resolve) => (resolveRead = resolve)));
    const store = createCloudStore(h.api);
    store.start();
    h.emit(op({ id: 'a', status: 'downloading' }));
    resolveRead([op({ id: 'a', status: 'queued' })]);
    await vi.waitFor(() => expect(store.getSnapshot().operationsLoading).toBe(false));
    expect(selectOperations(store.getSnapshot())[0]?.status).toBe('downloading');
    store.stop();
  });

  it('admits one action per app until its operation reaches a terminal status', async () => {
    const h = harness();
    const store = createCloudStore(h.api);
    store.start();
    await store.admit('cast', async () => op({ status: 'queued' }));
    expect(store.isAdmitted('cast')).toBe(true);
    expect(store.getSnapshot().admittedApps.has('cast')).toBe(true);
    await expect(store.admit('cast', async () => op())).rejects.toThrow(/already has an operation/);
    h.emit(op({ status: 'done', finishedAt: '2026-10-01T00:02:00.000Z' }));
    expect(store.isAdmitted('cast')).toBe(false);
    store.stop();
  });

  it('releases an admission when the work rejects, and counts each admission as a revision', async () => {
    const h = harness();
    const store = createCloudStore(h.api);
    await expect(store.admit('flux', async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(store.isAdmitted('flux')).toBe(false);
    expect(store.revision('flux')).toBe(1);
    await store.admit('flux', async () => undefined);
    expect(store.revision('flux')).toBe(2);
  });

  it('releases at once when the terminal push arrives before the reply', async () => {
    const h = harness();
    const store = createCloudStore(h.api);
    store.start();
    await store.admit('cast', async () => {
      h.emit(op({ status: 'done', finishedAt: '2026-10-01T00:02:00.000Z' }));
      return op({ status: 'queued' });
    });
    expect(store.isAdmitted('cast')).toBe(false);
    store.stop();
  });
});
