// The one place the renderer's view of the desktop bridge lives. It owns
// every subscription to the bridge's push streams (one overview listener, one
// operation listener, for the lifetime of the store), the cached overview and
// operations, the load/refresh/error state, and the per-app admission map that
// stops an app being submitted twice while its IPC reply is pending.
//
// Components read it through `useCloudStore`/`useCloudSelector` (see
// hooks/use-cloud-store.ts) with selectors; nothing else subscribes to
// `api.onOverview` / `api.onOperation`. The store is created once per bridge
// by the component that owns the window (App), never keyed on module state.
//
// Ordering rule carried over from the hooks this replaced: the push
// subscriptions are opened before the first reads, and a read reply never
// replaces data that a push delivered while the read was in flight.
import type { SuiteAppId } from "@lumacast/suite";
import type {
  CloudDesktopAPI,
  OperationSnapshot,
  SuiteOverview,
} from "../../shared/desktop-api";

export const isTerminalOperation = (operation: OperationSnapshot): boolean =>
  operation.status === "done" || operation.status === "failed" || operation.status === "cancelled";

export interface CloudSnapshot {
  api: CloudDesktopAPI;
  overview: SuiteOverview | null;
  /** Newest first. */
  operations: OperationSnapshot[];
  loading: boolean;
  operationsLoading: boolean;
  refreshing: boolean;
  overviewError: string | null;
  operationsError: string | null;
  refreshError: string | null;
  /** Apps with an admitted action whose operation has not reached a terminal status. */
  admittedApps: ReadonlySet<SuiteAppId>;
}

interface Admission {
  operationId?: string;
  latest?: OperationSnapshot;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Try again.";
}

export interface CloudStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => CloudSnapshot;
  /** Opens the push subscriptions and runs the first reads. Idempotent. */
  start: () => void;
  /** Closes the subscriptions; in-flight replies are ignored afterwards. */
  stop: () => void;
  retry: () => Promise<void>;
  refresh: () => Promise<void>;
  /** Re-reads only the local operation history, preserving newer pushed updates. */
  refreshOperations: () => Promise<void>;
  /** Runs `work` as the one admitted action for `app` until its operation ends. */
  admit: (app: SuiteAppId, work: () => Promise<OperationSnapshot | void>) => Promise<OperationSnapshot | void>;
  isAdmitted: (app: SuiteAppId) => boolean;
  /** Bumps when an app is admitted, so a failure can be tied to the attempt that produced it. */
  revision: (app: SuiteAppId) => number;
}

export function createCloudStore(api: CloudDesktopAPI): CloudStore {
  const listeners = new Set<() => void>();
  const operationsById = new Map<string, OperationSnapshot>();
  const pushedOperationRevisions = new Map<string, number>();
  const admissions = new Map<SuiteAppId, Admission>();
  const revisions = new Map<SuiteAppId, number>();

  let active = false;
  let unsubscribeOverview: (() => void) | null = null;
  let unsubscribeOperation: (() => void) | null = null;
  let overviewRequest = 0;
  let overviewRevision = 0;
  let operationsRequest = 0;
  let operationRevision = 0;

  let snapshot: CloudSnapshot = {
    api,
    overview: null,
    operations: [],
    loading: true,
    operationsLoading: true,
    refreshing: false,
    overviewError: null,
    operationsError: null,
    refreshError: null,
    admittedApps: new Set(),
  };

  const sortedOperations = (): OperationSnapshot[] =>
    Array.from(operationsById.values()).sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  const commit = (patch: Partial<CloudSnapshot>): void => {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  };
  const commitOperations = (): void => commit({ operations: sortedOperations() });
  const commitAdmissions = (): void => commit({ admittedApps: new Set(admissions.keys()) });

  async function readOverview(refresh: boolean): Promise<void> {
    if (!active) return;
    const request = ++overviewRequest;
    const revision = overviewRevision;
    commit({
      loading: snapshot.overview === null,
      refreshing: refresh,
      overviewError: null,
      refreshError: null,
    });
    try {
      const next = await (refresh ? api.refresh() : api.overview());
      if (!active || request !== overviewRequest) return;
      commit({
        overview: revision === overviewRevision ? next : snapshot.overview,
        loading: false,
        refreshing: false,
      });
    } catch (error) {
      if (!active || request !== overviewRequest) return;
      const message = revision === overviewRevision ? errorMessage(error) : null;
      commit({
        loading: false,
        refreshing: false,
        overviewError: refresh || message === null ? null : `Could not load apps. ${message}`,
        refreshError: refresh && message !== null ? `Could not refresh apps. ${message}` : null,
      });
    }
  }

  async function readOperations(): Promise<void> {
    if (!active) return;
    const request = ++operationsRequest;
    const revision = operationRevision;
    commit({ operationsLoading: true, operationsError: null });
    try {
      const next = await api.operations();
      if (!active || request !== operationsRequest) return;
      const fresh = new Map(next.map((operation) => [operation.id, operation]));
      for (const [id, pushedRevision] of pushedOperationRevisions) {
        const pushed = operationsById.get(id);
        if (pushedRevision > revision && pushed) fresh.set(id, pushed);
      }
      operationsById.clear();
      fresh.forEach((operation, id) => operationsById.set(id, operation));
      commit({ operations: sortedOperations(), operationsLoading: false, operationsError: null });
    } catch (error) {
      if (!active || request !== operationsRequest) return;
      commit({ operationsLoading: false, operationsError: `Could not load activity. ${errorMessage(error)}` });
    }
  }

  function release(app: SuiteAppId, admission: Admission): void {
    if (admissions.get(app) !== admission) return;
    admissions.delete(app);
    commitAdmissions();
  }

  function handleOperation(operation: OperationSnapshot): void {
    if (!active) return;
    pushedOperationRevisions.set(operation.id, ++operationRevision);
    operationsById.set(operation.id, operation);

    // One latest event per admitted app handles a terminal push that arrives
    // before its IPC reply, without retaining operation history.
    const admission = admissions.get(operation.app);
    if (admission) {
      admission.latest = operation;
      if (admission.operationId === operation.id && isTerminalOperation(operation)) {
        admissions.delete(operation.app);
        snapshot = { ...snapshot, admittedApps: new Set(admissions.keys()) };
      }
    }
    commitOperations();
  }

  const store: CloudStore = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,

    start() {
      if (active) return;
      active = true;
      unsubscribeOverview = api.onOverview((next) => {
        if (!active) return;
        overviewRevision += 1;
        commit({ overview: next, loading: false, overviewError: null, refreshError: null });
      });
      unsubscribeOperation = api.onOperation(handleOperation);
      void store.retry();
    },

    stop() {
      if (!active) return;
      active = false;
      unsubscribeOverview?.();
      unsubscribeOperation?.();
      unsubscribeOverview = null;
      unsubscribeOperation = null;
    },

    retry: async () => {
      await Promise.all([readOverview(false), readOperations()]);
    },
    refresh: () => readOverview(true),
    refreshOperations: () => readOperations(),

    isAdmitted: (app) => admissions.has(app),
    revision: (app) => revisions.get(app) ?? 0,

    async admit(app, work) {
      if (admissions.has(app)) throw new Error("This app already has an operation in progress.");
      const admission: Admission = {};
      admissions.set(app, admission);
      revisions.set(app, (revisions.get(app) ?? 0) + 1);
      commitAdmissions();
      try {
        const operation = await work();
        if (operation && !isTerminalOperation(operation)) {
          admission.operationId = operation.id;
          if (admission.latest?.id !== operation.id || !isTerminalOperation(admission.latest)) {
            return operation;
          }
        }
        release(app, admission);
        return operation;
      } catch (error) {
        release(app, admission);
        throw error;
      }
    },
  };
  return store;
}

// --- selectors ----------------------------------------------------------

export const selectOverview = (state: CloudSnapshot): SuiteOverview | null => state.overview;
export const selectOperations = (state: CloudSnapshot): OperationSnapshot[] => state.operations;
