// Recovery actions for a failed operation: run it again (only when the app has
// no other operation in flight) and open the log folder. Retry goes through
// the same admission the card buttons use, so it cannot double-submit.
import { useState } from "react";
import type { CloudDesktopAPI, OperationSnapshot } from "../../shared/desktop-api";
import type { ManagedActionOwner } from "./use-cloud-actions";

function detail(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Try again.";
}

export function useOperationRecovery(api: CloudDesktopAPI, actions: ManagedActionOwner) {
  const [error, setError] = useState<string | null>(null);
  return {
    error,
    dismissError: () => setError(null),
    canRetry: (operation: OperationSnapshot) => !actions.busyApps.has(operation.app),
    retry(operation: OperationSnapshot) {
      if (actions.isBusy(operation.app)) return;
      setError(null);
      actions
        .admit(operation.app, () =>
          operation.kind === "uninstall"
            ? api.uninstall(operation.app, { removeUserData: operation.removeUserData ?? false })
            : api.install(operation.app, operation.version),
        )
        .catch((failure: unknown) => setError(`Could not retry. ${detail(failure)}`));
    },
    openLogs() {
      api.openLogs().catch((failure: unknown) => setError(`Could not open the logs. ${detail(failure)}`));
    },
  };
}
