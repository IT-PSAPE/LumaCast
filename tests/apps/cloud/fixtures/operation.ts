import type { OperationSnapshot } from '../../../../apps/cloud/shared/desktop-api';

/** The one place a complete OperationSnapshot fixture is spelled out. */
export function buildOperation(overrides: Partial<OperationSnapshot> = {}): OperationSnapshot {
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
    startedAt: '2026-09-26T00:00:00.000Z',
    finishedAt: null,
    ...overrides,
  };
}
