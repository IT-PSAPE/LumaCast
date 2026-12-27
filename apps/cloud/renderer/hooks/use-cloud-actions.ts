import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SuiteAppId } from "@lumacast/suite";
import type { CloudDesktopAPI, OperationSnapshot } from "../../shared/desktop-api";
import { activeOperationFor } from "../presentation";
import { isTerminalOperation, type CloudStore } from "../store/cloud-store";
import { useCloudSelector } from "./use-cloud-store";

/**
 * The per-app admission surface the action hooks use. Admission state lives in
 * the cloud store (one owner, one subscription); this only adapts it for
 * render: `operations` is the caller's current operation list, so an operation
 * seen by the UI counts as busy even before the store's admission map does.
 */
export function useManagedActionOwner(store: CloudStore, operations: OperationSnapshot[]) {
  const currentOperations = useRef(operations);
  useLayoutEffect(() => { currentOperations.current = operations; }, [operations]);
  // Re-render when admissions change; the selector returns the store's own
  // stable Set so it only fires on a real change.
  const admitted = useCloudSelector(store, (snapshot) => snapshot.admittedApps);
  return {
    admit: store.admit,
    refreshOperations: async () => {
      await store.refreshOperations();
      return store.getSnapshot().operations;
    },
    revision: store.revision,
    // Render from the current snapshot. The ref below is for event handlers
    // captured by an older render, and is only refreshed after this render.
    busyApps: new Set([...admitted, ...operations.filter((operation) => !isTerminalOperation(operation)).map((operation) => operation.app)]),
    // Existing operations are seeded by the store; owned replies cover the gap
    // before a queued push and remain owned until their terminal push.
    isBusy: (app: SuiteAppId) => store.isAdmitted(app) || Boolean(activeOperationFor(app, currentOperations.current)),
  };
}

export type ManagedActionOwner = ReturnType<typeof useManagedActionOwner>;

export interface ActionFailure<Action> {
  key: string;
  action: Action;
  title: string;
  detail: string;
}

export function useActionFeedback<Action>(api: CloudDesktopAPI) {
  // A new session (and cleared feedback) starts whenever the api changes, so the
  // session is bound to the api that created it.
  const session = useMemo(() => ({
    api,
    active: false,
    pending: new Map<string, object>(),
    failures: new Map<string, ActionFailure<Action>>(),
  }), [api]);
  const [snapshot, setSnapshot] = useState({ session, failures: [] as ActionFailure<Action>[] });
  const publish = () => {
    if (session.active) setSnapshot({ session, failures: [...session.failures.values()] });
  };
  useEffect(() => {
    session.active = true;
    setSnapshot({ session, failures: [] });
    return () => { session.active = false; session.pending.clear(); };
  }, [session]);
  return {
    ready: session.active,
    isActive: () => session.active,
    failures: snapshot.session === session && session.active ? snapshot.failures : [],
    isBusy: (key: string) => session.pending.has(key),
    dismiss(failure: ActionFailure<Action>) {
      if (session.failures.get(failure.key) !== failure) return;
      session.failures.delete(failure.key);
      publish();
    },
    cancel(key: string) {
      session.pending.delete(key);
      publish();
    },
    async run(key: string, action: Action, label: string,
      work: (api: CloudDesktopAPI, isCurrent: () => boolean) => Promise<unknown>) {
      if (!session.active || session.pending.has(key)) return;
      const token = {};
      const isCurrent = () => session.active && session.pending.get(key) === token;
      session.pending.set(key, token);
      session.failures.delete(key);
      publish();
      try {
        await work(session.api, isCurrent);
      } catch (error) {
        if (isCurrent()) {
          const detail = error instanceof Error && error.message ? error.message : "Try again.";
          session.failures.set(key, { key, action, title: label, detail });
        }
      } finally {
        if (isCurrent()) { session.pending.delete(key); publish(); }
      }
    },
  };
}
