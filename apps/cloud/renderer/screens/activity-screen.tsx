import { Badge, EmptyState, Panel, ReacstButton, Title } from "@lumacast/ui";
import { suiteApp } from "@lumacast/suite";
import type {
  CloudDesktopAPI,
  OperationKind,
  OperationSnapshot,
} from "../../shared/desktop-api";
import {
  failureAdvice,
  failureHeadline,
  formatRelativeTime,
  operationStatusLabel,
  verificationLabel,
} from "../presentation";
import type { ManagedActionOwner } from "../hooks/use-cloud-actions";
import { useOperationRecovery } from "../hooks/use-operation-recovery";

const ACTIVE_STATUSES = new Set([
  "queued",
  "downloading",
  "verifying",
  "installing",
  "removing",
]);

const KIND_LABEL: Record<OperationKind, string> = {
  install: "Install",
  update: "Update",
  downgrade: "Downgrade",
  uninstall: "Uninstall",
};

interface ActivityScreenProps {
  operations: OperationSnapshot[];
  api: CloudDesktopAPI;
  actions: ManagedActionOwner;
}

export function ActivityScreen({ operations, api, actions }: ActivityScreenProps) {
  const recovery = useOperationRecovery(api, actions);
  return (
    <div className="flex flex-col gap-6">
      <Title.h4>Activity</Title.h4>
      {recovery.error ? (
        <p role="alert" className="paragraph-xs text-error">
          {recovery.error}
        </p>
      ) : null}

      {operations.length === 0 ? (
        <EmptyState.Root>
          <EmptyState.Title>No activity yet</EmptyState.Title>
        </EmptyState.Root>
      ) : (
        <div className="flex flex-col gap-2">
          {operations.map((operation) => {
            const descriptor = suiteApp(operation.app);
            const isActive = ACTIVE_STATUSES.has(operation.status);
            return (
              <Panel
                key={operation.id}
                variant="raised"
                density="compact"
                fill={false}
              >
                <Panel.Header divided={false}>
                  <Panel.HeaderTitle>
                    {descriptor.productName}
                  </Panel.HeaderTitle>
                  <Panel.HeaderActions className="label-xs text-tertiary">
                    {KIND_LABEL[operation.kind]} {operation.version} ·{" "}
                    {formatRelativeTime(
                      operation.finishedAt ?? operation.startedAt,
                      Date.now(),
                    )}
                  </Panel.HeaderActions>
                </Panel.Header>
                <Panel.Body scroll={false} padded className="pt-0">
                  {isActive ? (
                    <div className="h-1 w-full overflow-hidden rounded-full bg-tertiary">
                      <div
                        className="h-full rounded-full bg-brand transition-all"
                        style={{
                          width: `${operation.progress.percent ?? 30}%`,
                        }}
                      />
                    </div>
                  ) : operation.status === "failed" ? (
                    <div className="flex flex-col gap-2">
                      <p className="paragraph-xs text-error" role="alert">
                        <strong>{failureHeadline(operation, descriptor.productName)}.</strong>{" "}
                        {operation.error ?? "The operation failed."}{" "}
                        {failureAdvice(operation)}
                      </p>
                      <div className="flex gap-2">
                        <ReacstButton
                          variant="ghost"
                          size="xs"
                          disabled={!recovery.canRetry(operation)}
                          onClick={() => recovery.retry(operation)}
                        >
                          Retry
                        </ReacstButton>
                        <ReacstButton variant="ghost" size="xs" onClick={recovery.openLogs}>
                          Open logs
                        </ReacstButton>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span className="label-xs text-tertiary">
                        {operationStatusLabel(operation)}
                      </span>
                      {operation.verification ? (
                        <Badge tone={operation.verification.trust === "unverified" ? "warning" : "success"}>
                          {verificationLabel(operation)}
                        </Badge>
                      ) : null}
                    </div>
                  )}
                </Panel.Body>
              </Panel>
            );
          })}
        </div>
      )}
    </div>
  );
}
