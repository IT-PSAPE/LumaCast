import { EmptyState, ListRow, Label, Button, Title, Toolbar, Progress } from "@lumacast/ui";
import { suiteApp, type SuiteAppId } from "@lumacast/suite";
import type { CloudDesktopAPI, OperationSnapshot, SuiteOverview } from "../../shared/desktop-api";
import { PermissionDialog } from "../components/permission-dialog";
import { activeOperationFor, formatRelativeTime, isCancellable, listedUpdates, operationStatusLabel } from "../presentation";
import { ActionErrors } from "../components/action-errors";
import type { ManagedActionOwner } from "../hooks/use-cloud-actions";
import { useManagedActions } from "../hooks/use-managed-actions";
import type { OperationCancellationOwner } from "../hooks/use-operation-cancellation";

interface UpdatesScreenProps {
  overview: SuiteOverview;
  operations: OperationSnapshot[];
  api: CloudDesktopAPI;
  actions: ManagedActionOwner;
  cancellation: OperationCancellationOwner;
  /** False while the machine has no connection: updating is disabled with a reason. */
  online?: boolean;
}

export function UpdatesScreen({ overview, operations, api, actions, cancellation, online = true }: UpdatesScreenProps) {
  const managed = useManagedActions(api, overview, actions);

  const { companionUpdates, selfUpdateListed } = listedUpdates(overview);
  const hasUpdates = companionUpdates.length > 0 || selfUpdateListed;
  const isAppBusy = (app: SuiteAppId) =>
    actions.busyApps.has(app) || Boolean(activeOperationFor(app, operations));
  const eligibleCompanionUpdates = companionUpdates.filter(
    (state) => !isAppBusy(state.app),
  );

  function updateApp(app: SuiteAppId): void {
    managed.request({ kind: "install", app });
  }

  function updateAll(): void {
    if (!online) return;
    eligibleCompanionUpdates.forEach((state) =>
      managed.request({ kind: "install", app: state.app }, true),
    );
  }

  return (
    <div className="flex grow flex-col gap-6">
      <Toolbar label="Updates" className="px-0">
        <Toolbar.Start>
          <Title.h4>Updates</Title.h4>
        </Toolbar.Start>
        <Toolbar.End>
          {eligibleCompanionUpdates.length > 1 ? (
            <Toolbar.Button
              variant="tinted"
              disabled={!online || !managed.ready}
              onClick={updateAll}
            >
              Update apps
            </Toolbar.Button>
          ) : null}
        </Toolbar.End>
      </Toolbar>
      <ActionErrors failures={managed.failures} onRetry={managed.retry} onDismiss={managed.dismiss} isBusy={(failure) => actions.busyApps.has(failure.action.action.app)} />

      {!online && hasUpdates ? (
        <p className="paragraph-xs text-tertiary">Offline. Reconnect to install updates.</p>
      ) : null}

      {!hasUpdates ? (
        <EmptyState.Root fill>
          <EmptyState.Title>Everything is up to date</EmptyState.Title>
          <EmptyState.Description>
            Last checked{" "}
            {formatRelativeTime(overview.catalog.fetchedAt, Date.now())}
            {overview.selfUpdate.status === "unavailable"
              ? ". LumaCloud itself is not checked in a development build."
              : ""}
          </EmptyState.Description>
        </EmptyState.Root>
      ) : (
        <div className="flex flex-col gap-2">
          {selfUpdateListed ? (
            <ListRow actions="always">
              <ListRow.Content className="py-1">
                <Label.sm tone="primary">LumaCloud</Label.sm>
                <Label.xs tone="muted" className="w-full">{overview.host.cloudVersion} → {overview.selfUpdate.availableVersion ?? "—"}</Label.xs>
              </ListRow.Content>
              <ListRow.Actions>
                {overview.selfUpdate.status === "downloading" ? (
                  <div className="flex w-36 flex-col gap-1">
                    <Progress
                      size="sm"
                      value={overview.selfUpdate.percent}
                      label="Downloading LumaCloud update"
                    />
                    <span className="label-xs text-tertiary">
                      {overview.selfUpdate.percent === null
                        ? "Downloading…"
                        : `Downloading ${Math.round(overview.selfUpdate.percent)}%`}
                    </span>
                  </div>
                ) : (
                  <Button
                    variant="tinted"
                    disabled={!online}
                    onClick={() => {
                      void api.installSelfUpdate();
                    }}
                  >
                    {overview.selfUpdate.status === "ready"
                      ? "Restart to Update"
                      : "Update & Restart"}
                  </Button>
                )}
              </ListRow.Actions>
            </ListRow>
          ) : null}

          {companionUpdates.map((state) => {
            const descriptor = suiteApp(state.app);
            const operation = activeOperationFor(state.app, operations);
            const busy = isAppBusy(state.app);
            const operationLabel = operation ? operationStatusLabel(operation) : null;
            const compactOperationLabel =
              operation?.status === "downloading" && operation.progress.percent !== null
                ? `Downloading ${Math.round(operation.progress.percent)}%`
                : operationLabel;
            return (
              <ListRow key={state.app} actions="always">
                <ListRow.Content className="py-1">
                  <Label.sm tone="primary">{descriptor.productName}</Label.sm>
                  <Label.xs tone="muted" className="w-full">{state.installed?.version ?? "—"} → {state.latest?.version ?? "—"}</Label.xs>
                </ListRow.Content>
                <ListRow.Actions className="flex items-center gap-2">
                  {operation ? (
                    <div className="flex w-44 items-center gap-2">
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <Progress
                          size="sm"
                          value={operation.progress.percent}
                          label={`${descriptor.productName}: ${operationLabel}`}
                        />
                        <span className="label-xs truncate text-tertiary">
                          {compactOperationLabel}
                        </span>
                      </div>
                      {isCancellable(operation) ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={cancellation.pendingIds.has(operation.id)}
                          onClick={() => {
                            void cancellation.cancel(operation);
                          }}
                        >
                          {cancellation.pendingIds.has(operation.id) ? "Cancelling…" : "Cancel"}
                        </Button>
                      ) : null}
                    </div>
                  ) : busy ? (
                    <span className="label-xs text-tertiary">Starting…</span>
                  ) : (
                    <Button
                      variant="tinted"
                      disabled={!online || !managed.ready}
                      onClick={() => updateApp(state.app)}
                    >
                      Update
                    </Button>
                  )}
                </ListRow.Actions>
              </ListRow>
            );
          })}
        </div>
      )}

      <PermissionDialog
        open={managed.pending !== null}
        descriptor={managed.pending ? suiteApp(managed.pending.action.app) : null}
        busy={managed.allowing}
        onAllow={() => {
          if (managed.pending) managed.allow(managed.pending);
        }}
        onNotNow={() => { if (managed.pending) managed.notNow(managed.pending); }}
      />
    </div>
  );
}
