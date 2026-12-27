// Turns operation status transitions into one sentence for a screen-reader
// live region. History loaded at startup is never announced (an operation is
// only spoken about once it has been seen in progress), progress ticks are not
// announced, and failures are spoken by the notice beside the app's button.
import { useEffect, useRef, useState } from "react";
import { suiteApp } from "@lumacast/suite";
import type { OperationSnapshot } from "../../shared/desktop-api";
import { operationAnnouncement } from "../presentation";
import { isTerminalOperation } from "../store/cloud-store";

export function useOperationAnnouncement(operations: readonly OperationSnapshot[]): string {
  const lastStatus = useRef(new Map<string, string>());
  const [message, setMessage] = useState("");
  useEffect(() => {
    let latest = "";
    // `operations` is newest first; walk oldest to newest so the newest wins.
    for (const operation of [...operations].reverse()) {
      const previous = lastStatus.current.get(operation.id);
      if (previous === operation.status) continue;
      lastStatus.current.set(operation.id, operation.status);
      if (previous === undefined && isTerminalOperation(operation)) continue;
      if (operation.status === "failed") continue;
      latest = operationAnnouncement(operation, suiteApp(operation.app).productName);
    }
    if (latest) setMessage(latest);
  }, [operations]);
  return message;
}
