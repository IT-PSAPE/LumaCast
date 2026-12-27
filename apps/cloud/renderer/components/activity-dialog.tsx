import { ClockCounterClockwise } from '@phosphor-icons/react';
import { Badge, Body, Button, EmptyState, Label, Modal, Progress, Spinner } from "@lumacast/ui";
import { suiteApp, type SuiteAppId } from "@lumacast/suite";
import type { CloudDesktopAPI, OperationSnapshot, PermissionGrant } from "../../shared/desktop-api";
import type { ManagedActionOwner } from "../hooks/use-cloud-actions";
import { useOperationRecovery } from "../hooks/use-operation-recovery";
import {
  activeOperationFor,
  activityDay,
  activityTime,
  activityTitle,
  operationStatusLabel,
  outcomeNotice,
  verificationLabel,
} from "../presentation";
import { AppIcon } from "./app-icon";
import { NoticeButton } from "./notice-button";

interface ActivityDialogProps {
  open: boolean;
  onClose: () => void;
  operations: OperationSnapshot[];
  grants: readonly PermissionGrant[];
  loading: boolean;
  failed: boolean;
  onRetryLoad: () => void;
  api: CloudDesktopAPI;
  actions: ManagedActionOwner;
}

type ActivityEvent =
  | { kind: "operation"; at: string; operation: OperationSnapshot }
  | { kind: "grant"; at: string; app: SuiteAppId };

function eventsOf(operations: readonly OperationSnapshot[], grants: readonly PermissionGrant[]): ActivityEvent[] {
  const events: ActivityEvent[] = [
    ...operations.map((operation): ActivityEvent => ({ kind: "operation", at: operation.finishedAt ?? operation.startedAt, operation })),
    ...grants.map((grant): ActivityEvent => ({ kind: "grant", at: grant.grantedAt, app: grant.app })),
  ];
  return events.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

function groupByDay(events: ActivityEvent[], now: number): Array<{ day: string; events: ActivityEvent[] }> {
  const groups: Array<{ day: string; events: ActivityEvent[] }> = [];
  for (const event of events) {
    const day = activityDay(event.at, now);
    const last = groups[groups.length - 1];
    if (last?.day === day) last.events.push(event);
    else groups.push({ day, events: [event] });
  }
  return groups;
}

/** What LumaCloud ran, is running, and what failed, newest first and grouped by day. */
export function ActivityDialog({ open, onClose, operations, grants, loading, failed, onRetryLoad, api, actions }: ActivityDialogProps) {
  const recovery = useOperationRecovery(api, actions);
  const events = eventsOf(operations, grants);
  const groups = groupByDay(events, Date.now());

  return (
    <Modal open={open} onClose={onClose}>
      <Modal.Header><Modal.Title>Activity</Modal.Title></Modal.Header>
      <Modal.Body className="overflow-y-auto px-4 py-4">
        {events.length === 0 && loading ? (
          <div role="status" aria-label="Loading activity" className="flex justify-center py-6"><Spinner /></div>
        ) : events.length === 0 && failed ? (
          <EmptyState.Root role="alert" className="py-6">
            <EmptyState.Icon><ClockCounterClockwise /></EmptyState.Icon>
            <EmptyState.Title>Couldn't load activity</EmptyState.Title>
            <EmptyState.Description>Try again in a moment.</EmptyState.Description>
            <EmptyState.Action><Button size="sm" onClick={onRetryLoad}>Retry</Button></EmptyState.Action>
          </EmptyState.Root>
        ) : events.length === 0 ? (
          <EmptyState.Root className="py-6">
            <EmptyState.Icon><ClockCounterClockwise /></EmptyState.Icon>
            <EmptyState.Title>No activity yet</EmptyState.Title>
            <EmptyState.Description>Installs, updates and removals show up here.</EmptyState.Description>
          </EmptyState.Root>
        ) : (
          <div className="flex flex-col gap-5">
            {recovery.error ? <Body.sm role="alert" tone="error">{recovery.error}</Body.sm> : null}
            {groups.map((group) => (
              <section key={group.day} aria-label={group.day} className="flex flex-col gap-3">
                <Label.sm tone="muted">{group.day}</Label.sm>
                <ul className="m-0 flex list-none flex-col gap-3 p-0">
                  {group.events.map((event) =>
                    event.kind === "grant" ? (
                      <li key={`grant-${event.app}`} className="flex items-start gap-3">
                        <AppIcon app={event.app} />
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <Label.md tone="primary">{`Allowed LumaCloud to manage ${suiteApp(event.app).productName}`}</Label.md>
                          <Label.sm tone="muted">{activityTime(event.at)}</Label.sm>
                        </div>
                      </li>
                    ) : (
                      <OperationRow
                        key={event.operation.id}
                        operation={event.operation}
                        canRetry={recovery.canRetry(event.operation) && !activeOperationFor(event.operation.app, operations)}
                        onRetry={() => recovery.retry(event.operation)}
                        onOpenLogs={recovery.openLogs}
                      />
                    ),
                  )}
                </ul>
              </section>
            ))}
          </div>
        )}
      </Modal.Body>
    </Modal>
  );
}

function OperationRow({ operation, canRetry, onRetry, onOpenLogs }: { operation: OperationSnapshot; canRetry: boolean; onRetry: () => void; onOpenLogs: () => void }) {
  const productName = suiteApp(operation.app).productName;
  const title = activityTitle(operation, productName);
  const time = activityTime(operation.finishedAt ?? operation.startedAt);
  const active = !["done", "failed", "cancelled"].includes(operation.status);
  const trust = operation.verification?.trust;
  const detail = [time, trust && trust !== "unverified" ? verificationLabel(operation) : null].filter(Boolean).join(" · ");

  return (
    <li className="flex items-start gap-3">
      <AppIcon app={operation.app} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Label.md tone="primary">{title}</Label.md>
        {active ? (
          <>
            <Progress size="sm" value={operation.progress.percent} label={title} />
            <Label.sm tone="muted">{operationStatusLabel(operation)}</Label.sm>
          </>
        ) : (
          <Label.sm tone="muted">{detail}</Label.sm>
        )}
      </div>
      {operation.status === "failed" ? (
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={!canRetry} aria-label={`Retry: ${title}`} onClick={onRetry}>Retry</Button>
          <NoticeButton
            notice={outcomeNotice(operation, productName)}
            size="sm"
            announce={false}
            actions={[{ id: "logs", label: "Open Logs", onSelect: onOpenLogs }]}
          />
        </div>
      ) : trust === "unverified" && operation.status === "done" ? (
        <Badge tone="neutral">Not signed</Badge>
      ) : null}
    </li>
  );
}
