import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { suiteApp } from "@lumacast/suite";
import type { CloudDesktopAPI, OperationSnapshot } from "../../shared/desktop-api";
import { isCancellable, operationStatusLabel } from "../presentation";
import type { ManagedActionOwner } from "./use-cloud-actions";

export interface OperationCancellationFailure {
  key: string;
  operation: OperationSnapshot;
  message: string;
  retryable: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Try again.";
}

function failureFor(
  operation: OperationSnapshot,
  error: unknown,
): OperationCancellationFailure | null {
  if (operation.status === "cancelled") return null;

  const name = suiteApp(operation.app).productName;
  if (isCancellable(operation)) {
    return {
      key: operation.id,
      operation,
      message: `Could not cancel ${name} while ${operationStatusLabel(operation).toLowerCase()}. ${errorMessage(error)}`,
      retryable: true,
    };
  }

  if (operation.status === "done") {
    return {
      key: operation.id,
      operation,
      message: `${name} finished before cancellation reached it.`,
      retryable: false,
    };
  }
  if (operation.status === "failed") {
    return {
      key: operation.id,
      operation,
      message: `${name} failed before cancellation reached it.`,
      retryable: false,
    };
  }

  return {
    key: operation.id,
    operation,
    message: `Could not cancel ${name}. It is ${operationStatusLabel(operation).toLowerCase()} and will finish.`,
    retryable: false,
  };
}

export function useOperationCancellation(
  api: CloudDesktopAPI,
  operations: OperationSnapshot[],
  actions: ManagedActionOwner,
) {
  const latestOperations = useRef(operations);
  const mounted = useRef(false);
  const pendingRef = useRef(new Set<string>());
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
  const [failureMap, setFailureMap] = useState<Map<string, OperationCancellationFailure>>(new Map());

  useLayoutEffect(() => {
    latestOperations.current = operations;
  }, [operations]);

  useEffect(() => {
    const byId = new Map(operations.map((operation) => [operation.id, operation]));
    setFailureMap((current) => {
      let changed = false;
      const next = new Map(current);
      for (const [operationId, failure] of current) {
        const operation = byId.get(operationId);
        if (!operation) {
          next.delete(operationId);
          changed = true;
          continue;
        }

        if (operation.status === "cancelled") {
          next.delete(operationId);
          changed = true;
          continue;
        }

        const updated = isCancellable(operation)
          ? { ...failure, operation }
          : failureFor(
              operation,
              new Error("The operation can no longer be cancelled."),
            );
        if (!updated) {
          next.delete(operationId);
          changed = true;
        } else if (
          failure.operation !== operation ||
          failure.retryable !== updated.retryable ||
          failure.message !== updated.message
        ) {
          next.set(operationId, updated);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [operations]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function updatePending(operationId: string, pending: boolean): void {
    if (pending) pendingRef.current.add(operationId);
    else pendingRef.current.delete(operationId);
    if (mounted.current) setPendingIds(new Set(pendingRef.current));
  }

  function setFailure(failure: OperationCancellationFailure | null, operationId: string): void {
    if (!mounted.current) return;
    setFailureMap((current) => {
      const next = new Map(current);
      if (failure) next.set(operationId, failure);
      else next.delete(operationId);
      return next;
    });
  }

  async function refreshCurrentOperation(operationId: string): Promise<OperationSnapshot | undefined> {
    let current = latestOperations.current.find((operation) => operation.id === operationId);
    if (!current || isCancellable(current)) {
      try {
        const refreshed = await actions.refreshOperations();
        current = refreshed.find((operation) => operation.id === operationId) ?? current;
      } catch {
        // Keep the latest pushed snapshot. The store already exposes any read failure.
      }
    }
    return current;
  }

  async function requestCancel(operation: OperationSnapshot): Promise<void> {
    const operationId = operation.id;
    if (pendingRef.current.has(operationId)) return;

    const current = latestOperations.current.find((candidate) => candidate.id === operationId) ?? operation;
    if (!isCancellable(current)) {
      setFailure(failureFor(current, new Error("The operation can no longer be cancelled.")), operationId);
      return;
    }

    updatePending(operationId, true);
    setFailure(null, operationId);
    try {
      await api.cancel(operationId);
    } catch (error) {
      const latest = await refreshCurrentOperation(operationId) ?? current;
      setFailure(failureFor(latest, error), operationId);
    } finally {
      updatePending(operationId, false);
    }
  }

  async function retry(failure: OperationCancellationFailure): Promise<void> {
    if (pendingRef.current.has(failure.operation.id)) return;
    const current = await refreshCurrentOperation(failure.operation.id) ?? failure.operation;
    if (!isCancellable(current)) {
      setFailure(failureFor(current, new Error("The operation can no longer be cancelled.")), current.id);
      return;
    }
    await requestCancel(current);
  }

  return {
    failures: Array.from(failureMap.values()),
    pendingIds,
    cancel: requestCancel,
    retry,
    dismiss(failure: OperationCancellationFailure) {
      setFailure(null, failure.operation.id);
    },
  };
}

export type OperationCancellationOwner = ReturnType<typeof useOperationCancellation>;
