// The export operation lifecycle as an explicit state machine, owned by the
// store so it is per-store (not a module global) and tied to the document
// session. One operation may run per document: it is `running` until the sink
// close is admitted (`sealed`, after which cancellation can no longer undo
// publication), then released. A document-session change aborts and orphans
// the operation.
//
//   begin() -> running --seal()--> sealed --release()--> (none)
//                 |                                          ^
//                 +--cancel()/session change--> aborted -----+
export interface ExportOperation {
  readonly controller: AbortController;
  readonly documentSession: number;
  /** True once Close is admitted; cancel() is then a no-op. */
  sealed: boolean;
}

export interface ExportOperations {
  /** A running operation belongs to the current document. */
  hasCurrent(): boolean;
  /** Admits a new operation, or null when the current document already has one. A stale operation (other document) is aborted. */
  begin(controller: AbortController): ExportOperation | null;
  /** The operation is still the active one for the current document. */
  owns(operation: ExportOperation): boolean;
  seal(operation: ExportOperation): void;
  /** Aborts `controller`'s operation unless it is sealed or no longer active. */
  cancel(controller: AbortController | null): void;
  release(operation: ExportOperation): void;
}

export interface ExportOperationHost {
  getDocumentSession(): number;
  subscribe(listener: () => void): () => void;
}

export function createExportOperations(host: ExportOperationHost): ExportOperations {
  let active: ExportOperation | null = null;
  const unsubscribers = new Map<ExportOperation, () => void>();

  const hasCurrent = () => active !== null && active.documentSession === host.getDocumentSession();

  function release(operation: ExportOperation): void {
    unsubscribers.get(operation)?.();
    unsubscribers.delete(operation);
    if (active === operation) active = null;
  }

  return {
    hasCurrent,
    begin(controller) {
      if (hasCurrent()) return null;
      active?.controller.abort();
      const operation: ExportOperation = { controller, documentSession: host.getDocumentSession(), sealed: false };
      active = operation;
      unsubscribers.set(operation, host.subscribe(() => {
        if (host.getDocumentSession() === operation.documentSession) return;
        release(operation);
        controller.abort();
      }));
      return operation;
    },
    owns: (operation) => active === operation && host.getDocumentSession() === operation.documentSession,
    seal(operation) {
      operation.sealed = true;
    },
    cancel(controller) {
      if (controller && active?.controller === controller && !active.sealed) controller.abort();
    },
    release,
  };
}
