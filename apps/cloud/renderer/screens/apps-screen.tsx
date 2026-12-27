import { useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowsClockwise, CheckSquare } from '@phosphor-icons/react';
import {
  Banner,
  Body,
  Button,
  Checkbox,
  Heading,
  Label,
  Modal,
  type MenuEntry,
} from "@lumacast/ui";
import {
  useMultiSelection,
  useMultiSelectionKeyHandler,
  type SelectionModifiers,
} from "@lumacast/selection";
import { suiteApp, type AppState, type SuiteAppId } from "@lumacast/suite";
import type {
  CloudDesktopAPI,
  OperationSnapshot,
  SuiteOverview,
} from "../../shared/desktop-api";
import { AppCard } from "../components/app-card";
import { NoticeButton } from "../components/notice-button";
import { PermissionDialog } from "../components/permission-dialog";
import { UninstallDialog } from "../components/uninstall-dialog";
import { VersionsDialog } from "../components/versions-dialog";
import {
  activeOperationFor,
  appCount,
  formatRelativeTime,
  isSelectable,
  joinNames,
  latestOutcomeFor,
  outcomeNotice,
  selectionSentence,
  selfUpdateNotice,
  updatableApps,
  type Notice,
} from "../presentation";
import type { ManagedActionOwner } from "../hooks/use-cloud-actions";
import { useManagedActions, type ManagedAction } from "../hooks/use-managed-actions";
import type { OperationCancellationOwner } from "../hooks/use-operation-cancellation";

type BulkActionKind = "install-update" | "uninstall";

interface BulkReview {
  kind: BulkActionKind;
  ids: SuiteAppId[];
  grantIds: SuiteAppId[];
}

function isEligibleForBulkAction(
  kind: BulkActionKind,
  app: SuiteAppId,
  overview: SuiteOverview,
  operations: OperationSnapshot[],
): boolean {
  if (app === "cloud" || activeOperationFor(app, operations)) return false;
  const state = overview.apps.find((entry) => entry.app === app);
  if (!state) return false;
  if (kind === "uninstall") return state.installed !== null;
  return Boolean(
    state.latest &&
    (state.status === "not-installed" || state.status === "update-available"),
  );
}

function isTerminalOperation(operation: OperationSnapshot): boolean {
  return ["done", "failed", "cancelled"].includes(operation.status);
}

async function waitForOperation(
  api: CloudDesktopAPI,
  initial: OperationSnapshot,
): Promise<OperationSnapshot> {
  if (isTerminalOperation(initial)) return initial;

  return new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe = () => {};
    const finish = (operation: OperationSnapshot) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      resolve(operation);
    };
    unsubscribe = api.onOperation((operation) => {
      if (operation.id === initial.id && isTerminalOperation(operation)) {
        finish(operation);
      }
    });

    void api.operations().then(
      (operations) => {
        const current = operations.find(
          (operation) => operation.id === initial.id,
        );
        if (current && isTerminalOperation(current)) finish(current);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        unsubscribe();
        reject(error);
      },
    );
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface AppsScreenProps {
  overview: SuiteOverview;
  operations: OperationSnapshot[];
  api: CloudDesktopAPI;
  refresh: () => Promise<void>;
  actions: ManagedActionOwner;
  cancellation: OperationCancellationOwner;
  /** Why the last refresh failed, shown beside Refresh. */
  refreshError?: string | null;
  /** False while the machine has no connection: installs and updates are disabled. */
  online?: boolean;
}

export function AppsScreen({
  overview,
  operations,
  api,
  refresh,
  actions,
  cancellation,
  refreshError = null,
  online = true,
}: AppsScreenProps) {
  const [selectMode, setSelectMode] = useState(false);
  const [checking, setChecking] = useState(false);
  const [versionsApp, setVersionsApp] = useState<SuiteAppId | null>(null);
  const [uninstallApp, setUninstallApp] = useState<SuiteAppId | null>(null);
  const [bulkReview, setBulkReview] = useState<BulkReview | null>(null);
  const [removeBulkUserData, setRemoveBulkUserData] = useState(false);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkError, setBulkError] = useState<{ title: string; detail: string } | null>(null);
  const bulkRunningRef = useRef(false);
  const rootRef = useRef<HTMLElement>(null);
  const managed = useManagedActions(api, overview, actions, () => bulkRunningRef.current);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [dismissedOutcomes, setDismissedOutcomes] = useState<ReadonlySet<string>>(new Set());
  const selectableIds = useMemo(
    () => overview.apps.filter(isSelectable).map((state) => state.app),
    [overview.apps],
  );
  const selection = useMultiSelection(selectableIds, "cloud-app-list");
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selection.selectedIds.size,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
  });
  const selectedAppIds = selectableIds.filter((app) => selection.selectedIds.has(app));
  const installUpdateIds = selectedAppIds.filter(
    (app) => !actions.busyApps.has(app) && isEligibleForBulkAction("install-update", app, overview, operations),
  );
  const uninstallIds = selectedAppIds.filter(
    (app) => !actions.busyApps.has(app) && isEligibleForBulkAction("uninstall", app, overview, operations),
  );
  const updatable = updatableApps(overview.apps, operations).filter((state) => !actions.busyApps.has(state.app));

  const versionsState = versionsApp
    ? (overview.apps.find((entry) => entry.app === versionsApp) ?? null)
    : null;
  const uninstallState = uninstallApp
    ? (overview.apps.find((entry) => entry.app === uninstallApp) ?? null)
    : null;

  function runInstall(app: SuiteAppId, version?: string): void {
    if (!online) return;
    managed.request({ kind: "install", app, version });
  }

  function updateAll(): void {
    if (!online) return;
    updatable.forEach((state) => managed.request({ kind: "install", app: state.app }, true));
  }

  async function check(): Promise<void> {
    if (checking) return;
    setChecking(true);
    try {
      await refresh();
    } finally {
      setChecking(false);
    }
  }

  function openLogs(): void {
    setLogsError(null);
    api.openLogs().catch((error: unknown) => setLogsError(`Could not open the logs. ${errorMessage(error)}`));
  }

  /** The one message each card carries: what failed last, else what is worth knowing. */
  function noticeFor(state: AppState): { content: Notice; actions: MenuEntry[] } | null {
    const { app } = state;
    if (app === "cloud") {
      const content = selfUpdateNotice(overview.selfUpdate);
      if (!content) return null;
      const version = overview.selfUpdate.availableVersion ?? state.latest?.version;
      return {
        content,
        actions: content.tone === "info" && version
          ? [{ id: "download", label: "Open Download Page", onSelect: () => void api.openReleaseNotes(app, version) }]
          : [{ id: "retry", label: "Try Again", onSelect: () => void api.checkForSelfUpdate() }, { id: "logs", label: "Open Logs", onSelect: openLogs }],
      };
    }

    const busy = !managed.ready || bulkRunning || actions.busyApps.has(app);
    const request = managed.failures.find((failure) => failure.action.action.app === app);
    if (request) {
      return {
        content: { tone: "error", title: request.title, detail: request.detail },
        actions: [
          {
            id: "retry",
            label: "Retry",
            disabled: busy || (request.action.action.kind === "open" && !state.installed),
            onSelect: () => managed.retry(request),
          },
          { id: "logs", label: "Open Logs", onSelect: openLogs },
          { id: "dismiss", label: "Dismiss", onSelect: () => managed.dismiss(request) },
        ],
      };
    }

    const latest = latestOutcomeFor(state, operations);
    const outcome = latest && !dismissedOutcomes.has(latest.id) ? latest : undefined;
    const cancel = cancellation.failures.filter((failure) => failure.operation.app === app).at(-1);
    if (cancel && outcome?.status !== "failed") {
      return {
        content: { tone: cancel.retryable ? "error" : "warning", title: cancel.message, detail: null },
        actions: [
          ...(cancel.retryable
            ? [{ id: "retry", label: "Cancel Again", disabled: cancellation.pendingIds.has(cancel.operation.id), onSelect: () => void cancellation.retry(cancel) }]
            : []),
          { id: "dismiss", label: "Dismiss", onSelect: () => cancellation.dismiss(cancel) },
        ],
      };
    }
    if (!outcome) return null;
    const again: ManagedAction = outcome.kind === "uninstall"
      ? { kind: "uninstall", app, removeUserData: outcome.removeUserData ?? false }
      : { kind: "install", app, version: outcome.version };
    return {
      content: outcomeNotice(outcome, suiteApp(app).productName),
      actions: [
        ...(outcome.status === "failed"
          ? [
              { id: "retry", label: "Retry", disabled: busy || (!online && outcome.kind !== "uninstall"), onSelect: () => managed.request(again) },
              { id: "logs", label: "Open Logs", onSelect: openLogs },
            ]
          : []),
        { id: "dismiss", label: "Dismiss", onSelect: () => setDismissedOutcomes((current) => new Set(current).add(outcome.id)) },
      ],
    };
  }

  function enterSelectMode(): void {
    selection.clearSelection();
    setSelectMode(true);
  }

  function exitSelectMode(): void {
    selection.clearSelection();
    setSelectMode(false);
  }

  function retainSelection(ids: SuiteAppId[]): void {
    selection.clearSelection();
    ids.forEach((app, index) => {
      selection.select(app, index === 0 ? {} : { ctrlKey: true });
    });
  }

  async function runBulkAction(
    kind: BulkActionKind,
    ids: SuiteAppId[],
    approvedGrantIds: SuiteAppId[],
    removeUserData = false,
  ): Promise<void> {
    if (bulkRunningRef.current) return;
    bulkRunningRef.current = true;
    setBulkRunning(true);
    setBulkError(null);
    // Each card shows its own progress while the group runs.
    setSelectMode(false);
    const approvedGrants = new Set(approvedGrantIds);

    try {
      for (let index = 0; index < ids.length; index += 1) {
        const app = ids[index]!;
        try {
          const [freshOverview, freshOperations] = await Promise.all([
            api.overview(),
            api.operations(),
          ]);
          if (
            actions.isBusy(app) || !isEligibleForBulkAction(kind, app, freshOverview, freshOperations)
          ) {
            throw new Error(
              "It is busy or is no longer eligible for this action.",
            );
          }

          const granted = freshOverview.settings.grants.some(
            (grant) => grant.app === app,
          );
          if (!granted && !approvedGrants.has(app)) {
            const remaining = ids.slice(index);
            const grantIds = remaining.filter(
              (candidate) =>
                !freshOverview.settings.grants.some(
                  (grant) => grant.app === candidate,
                ),
            );
            retainSelection(remaining);
            setSelectMode(true);
            setBulkReview({ kind, ids: remaining, grantIds });
            setRemoveBulkUserData(removeUserData);
            return;
          }
          const queued = await actions.admit(app, async () => {
            if (!granted) await api.grant(app);
            return kind === "install-update"
              ? await api.install(app)
              : await api.uninstall(app, { removeUserData });
          });
          if (!queued) throw new Error("The operation was not started.");
          const operation = await waitForOperation(api, queued);
          if (operation.status !== "done") {
            throw new Error(
              operation.error ?? `The operation ${operation.status}.`,
            );
          }
        } catch (error) {
          const remaining = ids.slice(index);
          retainSelection(remaining);
          setSelectMode(true);
          setBulkError({ title: `Stopped at ${suiteApp(app).productName}`, detail: errorMessage(error) });
          return;
        }
      }

      selection.clearSelection();
    } finally {
      bulkRunningRef.current = false;
      setBulkRunning(false);
    }
  }

  function requestBulkAction(kind: BulkActionKind, ids: SuiteAppId[]): void {
    if (bulkRunningRef.current || ids.length === 0) return;
    const grantIds = ids.filter(
      (app) => !overview.settings.grants.some((grant) => grant.app === app),
    );
    setBulkError(null);
    if (kind === "uninstall" || grantIds.length > 0) {
      setRemoveBulkUserData(false);
      setBulkReview({ kind, ids, grantIds });
      return;
    }
    void runBulkAction(kind, ids, []);
  }

  /**
   * Select-mode keys, for focus anywhere on the screen (dialogs are portals,
   * so their keys never count): Escape leaves select mode, Cmd/Ctrl+A ticks
   * every app that can be ticked, Delete removes the ticked apps.
   */
  function handleSelectModeKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
    if (!selectMode || bulkRunning) return;
    if (!(event.target instanceof Node) || !rootRef.current?.contains(event.target)) return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest("input, textarea, select, [contenteditable='true']"))
    ) {
      return;
    }
    if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      exitSelectMode();
      return;
    }
    handleSelectionKeys(event);
    if (event.defaultPrevented) return;
    if (event.key !== "Delete" || uninstallIds.length === 0) return;
    event.preventDefault();
    requestBulkAction("uninstall", uninstallIds);
  }

  const checkError = refreshError ?? (overview.catalog.status === "error" ? (overview.catalog.error ?? "Try again.") : null);
  const reviewNames = bulkReview ? bulkReview.ids.map((app) => suiteApp(app).productName) : [];
  const grantNames = bulkReview ? bulkReview.grantIds.map((app) => suiteApp(app).productName) : [];

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The Apps region owns its select-mode shortcuts.
    <section ref={rootRef} aria-labelledby="apps-title" className="flex flex-col gap-6" onKeyDown={handleSelectModeKeyDown}>
      <header className="flex min-h-control-md items-center gap-3">
        <Heading.md id="apps-title">Apps</Heading.md>
        <Label.sm tone="muted" aria-live="polite">
          {selectMode
            ? selectionSentence(selectedAppIds.length)
            : checking
              ? "Checking for updates…"
              : `Last checked ${formatRelativeTime(overview.catalog.fetchedAt, Date.now())}`}
        </Label.sm>
        <div className="ml-auto flex items-center gap-2">
          {selectMode ? (
            <>
              <Button
                size="md"
                disabled={bulkRunning || uninstallIds.length === 0}
                onClick={() => requestBulkAction("uninstall", uninstallIds)}
              >
                Uninstall
              </Button>
              <Button
                size="md"
                variant="primary"
                disabled={bulkRunning || !online || installUpdateIds.length === 0}
                onClick={() => requestBulkAction("install-update", installUpdateIds)}
              >
                Install and Update
              </Button>
            </>
          ) : updatable.length > 1 ? (
            <Button size="md" variant="primary" disabled={!online || !managed.ready} onClick={updateAll}>
              {`Update ${updatable.length} Apps`}
            </Button>
          ) : null}
          {bulkError ? (
            <NoticeButton
              notice={{ tone: "error", ...bulkError }}
              size="md"
              actions={[{ id: "dismiss", label: "Dismiss", onSelect: () => setBulkError(null) }]}
            />
          ) : null}
          <Button
            size="md"
            pressed={selectMode}
            disabled={bulkRunning || selectableIds.length === 0}
            onClick={() => (selectMode ? exitSelectMode() : enterSelectMode())}
          >
            <CheckSquare aria-hidden="true" />
            Select
          </Button>
          <Button size="md" disabled={checking} onClick={() => void check()}>
            <ArrowsClockwise aria-hidden="true" />
            Refresh
          </Button>
          {checkError ? (
            <NoticeButton
              notice={{ tone: "error", title: "Could not check for updates", detail: checkError }}
              size="md"
              actions={[{ id: "retry", label: "Retry", disabled: checking, onSelect: () => void check() }]}
            />
          ) : null}
        </div>
      </header>

      {logsError ? (
        <Banner tone="error"><Banner.Icon /><Banner.Content>{logsError}</Banner.Content><Banner.Dismiss onClick={() => setLogsError(null)} /></Banner>
      ) : null}

      <div
        role="group"
        aria-label="Apps"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
      >
        {overview.apps.map((state) => {
          const descriptor = suiteApp(state.app);
          const isSelf = state.app === "cloud";
          const activeOperation = activeOperationFor(state.app, operations);

          return (
            <AppCard
              key={state.app}
              descriptor={descriptor}
              state={state}
              isSelf={isSelf}
              version={isSelf ? overview.host.cloudVersion : (state.installed?.version ?? null)}
              selfUpdate={isSelf ? overview.selfUpdate : undefined}
              activeOperation={activeOperation}
              platform={overview.host.platform}
              offline={!online}
              selectMode={selectMode}
              selectable={isSelectable(state)}
              selected={selection.selectedIds.has(state.app)}
              selectionDisabled={bulkRunning}
              actionPending={!isSelf && (!managed.ready || bulkRunning || actions.busyApps.has(state.app))}
              onToggleSelect={(modifiers: SelectionModifiers) => selection.select(state.app, modifiers)}
              onPrimaryAction={(action) => {
                switch (action) {
                  case "install":
                  case "update":
                    runInstall(state.app);
                    break;
                  case "open":
                    managed.request({ kind: "open", app: state.app });
                    break;
                  case "self-check":
                    void api.checkForSelfUpdate();
                    break;
                  case "self-install":
                  case "self-restart":
                    void api.installSelfUpdate();
                    break;
                  case "none":
                    break;
                }
              }}
              onReveal={() => { void api.reveal(state.app); }}
              onVersions={() => setVersionsApp(state.app)}
              onUninstall={() => setUninstallApp(state.app)}
              onCancel={() => {
                if (activeOperation) void cancellation.cancel(activeOperation);
              }}
              cancelPending={Boolean(activeOperation && cancellation.pendingIds.has(activeOperation.id))}
              notice={noticeFor(state)}
            />
          );
        })}
      </div>

      <VersionsDialog
        open={versionsApp !== null}
        descriptor={versionsApp ? suiteApp(versionsApp) : null}
        installedVersion={versionsApp === "cloud" ? overview.host.cloudVersion : (versionsState?.installed?.version ?? null)}
        knownReleases={versionsState?.releases ?? []}
        readOnly={versionsApp === "cloud"}
        offline={!online}
        api={api}
        onClose={() => setVersionsApp(null)}
        onSelectVersion={(version) => {
          if (versionsApp) runInstall(versionsApp, version);
          setVersionsApp(null);
        }}
      />

      <UninstallDialog
        key={uninstallApp}
        open={uninstallApp !== null}
        descriptor={uninstallApp ? suiteApp(uninstallApp) : null}
        installedVersion={uninstallState?.installed?.version ?? null}
        onClose={() => setUninstallApp(null)}
        onConfirm={(removeUserData) => {
          const app = uninstallApp;
          if (app) managed.request({ kind: "uninstall", app, removeUserData });
          setUninstallApp(null);
        }}
      />

      <PermissionDialog
        open={managed.pending !== null}
        descriptor={managed.pending ? suiteApp(managed.pending.action.app) : null}
        busy={managed.allowing}
        onAllow={() => {
          if (managed.pending) managed.allow(managed.pending);
        }}
        onNotNow={() => { if (managed.pending) managed.notNow(managed.pending); }}
      />

      <Modal
        open={bulkReview !== null}
        onClose={() => setBulkReview(null)}
        size="sm"
        role={bulkReview?.kind === "uninstall" ? "alertdialog" : "dialog"}
      >
        <Modal.Header>
          <Modal.Title>
            {bulkReview?.kind === "uninstall"
              ? `Remove ${appCount(bulkReview.ids.length)}?`
              : `Allow LumaCloud to manage ${appCount(bulkReview?.grantIds.length ?? 0)}?`}
          </Modal.Title>
        </Modal.Header>
        {bulkReview ? (
          <Modal.Body className="flex flex-col gap-3 overflow-y-auto px-4 py-4">
            {bulkReview.kind === "uninstall" ? (
              <Body.md tone="secondary">{`${joinNames(reviewNames)} will be removed. This can't be undone.`}</Body.md>
            ) : null}
            {bulkReview.grantIds.length > 0 ? (
              <>
                <Body.md tone="secondary">
                  {bulkReview.kind === "uninstall"
                    ? `LumaCloud also needs permission to manage ${joinNames(grantNames)}.`
                    : `LumaCloud can then install, update, change the version of, remove and open ${joinNames(grantNames)}.`}
                </Body.md>
                <Body.sm tone="muted">{bulkReview.grantIds.map((app) => suiteApp(app).bundleId).join(", ")}</Body.sm>
              </>
            ) : null}
            {bulkReview.kind === "uninstall" ? (
              <Checkbox
                label="Also delete their data"
                checked={removeBulkUserData}
                onCheckedChange={setRemoveBulkUserData}
              />
            ) : null}
          </Modal.Body>
        ) : null}
        <Modal.Footer>
          {bulkReview ? (
            <>
              <Button variant="ghost" onClick={() => setBulkReview(null)}>
                {bulkReview.kind === "uninstall" ? "Cancel" : "Not Now"}
              </Button>
              <Button
                variant={bulkReview.kind === "uninstall" ? "danger" : "primary"}
                disabled={bulkRunning || bulkReview.ids.length === 0}
                onClick={() => {
                  const review = bulkReview;
                  setBulkReview(null);
                  void runBulkAction(review.kind, review.ids, review.grantIds, removeBulkUserData);
                }}
              >
                {bulkReview.kind === "uninstall"
                  ? bulkReview.grantIds.length > 0 ? "Allow and Remove" : "Remove"
                  : "Allow"}
              </Button>
            </>
          ) : null}
        </Modal.Footer>
      </Modal>
    </section>
  );
}
