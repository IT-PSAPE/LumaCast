import { useEffect, useState } from "react";
import { ClockCounterClockwise, GearSix } from '@phosphor-icons/react';
import {
  ApplicationMenuButton,
  Banner,
  Button,
  EmptyState,
  Spinner,
  StatusBar,
  StatusFigures,
  WindowChrome,
} from "@lumacast/ui";
import { useSuite } from "./hooks/use-suite";
import { useManagedActionOwner } from "./hooks/use-cloud-actions";
import { useOnline } from "./hooks/use-online";
import { useOperationAnnouncement } from "./hooks/use-operation-announcement";
import { useOperationCancellation } from "./hooks/use-operation-cancellation";
import { useSystemFigures } from "./hooks/use-system-figures";
import { formatRelativeTime } from "./presentation";
import { AppsScreen } from "./screens/apps-screen";
import { ActivityDialog } from "./components/activity-dialog";
import { SelfUpdateStatus } from "./components/self-update-status";
import { SettingsDialog } from "./components/settings-dialog";

function useSystemTheme(): void {
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = (matches: boolean) => {
      document.documentElement.dataset.theme = matches ? "dark" : "light";
    };
    apply(media.matches);
    const listener = (event: MediaQueryListEvent) => apply(event.matches);
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, []);
}

type DialogId = "activity" | "settings";

export function App() {
  useSystemTheme();

  const { overview, operations, loading, operationsLoading, operationsError, refreshing, error, retry, refresh, api, store } = useSuite();
  const actions = useManagedActionOwner(store, operations);
  const cancellation = useOperationCancellation(api, operations, actions);
  const online = useOnline(() => void refresh());
  const announcement = useOperationAnnouncement(operations);
  const figures = useSystemFigures(api);
  const [dialog, setDialog] = useState<DialogId | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  /** Opens something outside the window; a failure is shown above the apps. */
  function openOutside(name: string, open: () => Promise<void>): void {
    setOpenError(null);
    open().catch((failure: unknown) => setOpenError(`Could not open ${name}. ${failure instanceof Error ? failure.message : String(failure)}`));
  }
  const openLogs = () => openOutside("the logs", () => api.openLogs());

  // Settings… in the application menu (Cmd+, / Ctrl+,).
  useEffect(() => api.onMenuCommand((command) => {
    if (command === "open-settings") setDialog("settings");
  }), [api]);

  // The window has no native title bar, so the chrome (the only drag region)
  // renders in every state, including before the first overview arrives.
  const chrome = (
    <WindowChrome>
      <WindowChrome.Start draggable>
        <ApplicationMenuButton onOpen={(x, y) => api.showApplicationMenu(x, y)} />
        <WindowChrome.Title>LumaCloud</WindowChrome.Title>
      </WindowChrome.Start>
      {overview ? (
        <WindowChrome.End>
          <Button.Icon label="Activity" pressed={dialog === "activity"} onClick={() => setDialog("activity")}>
            <ClockCounterClockwise />
          </Button.Icon>
          <Button.Icon label="Settings" pressed={dialog === "settings"} onClick={() => setDialog("settings")}>
            <GearSix />
          </Button.Icon>
        </WindowChrome.End>
      ) : null}
    </WindowChrome>
  );

  if (!overview) {
    return (
      <div className="flex h-screen flex-col bg-primary">
        {chrome}
        <main className="flex min-h-0 flex-1" aria-busy={loading}>
          {loading ? (
            <EmptyState.Root role="status">
              <EmptyState.Icon><Spinner /></EmptyState.Icon>
              <EmptyState.Title>Loading apps…</EmptyState.Title>
            </EmptyState.Root>
          ) : (
            <EmptyState.Root role="alert">
              <EmptyState.Title>Couldn't load LumaCloud</EmptyState.Title>
              <EmptyState.Description>{error?.message}</EmptyState.Description>
              <EmptyState.Action>
                <Button onClick={() => void retry()}>Retry</Button>
              </EmptyState.Action>
            </EmptyState.Root>
          )}
        </main>
      </div>
    );
  }

  // Activity shows its own loading and failure states, and Refresh its own; the window-level banner covers the rest.
  const bannerError = error && error.source !== "refresh" && !(error.source === "operations" && dialog === "activity") ? error : null;

  return (
    <div className="flex h-screen flex-col bg-primary text-primary">
      {chrome}
      <main className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-8" aria-busy={refreshing}>
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {announcement}
        </div>
        {!online ? (
          <Banner tone="warning">
            <Banner.Icon />
            <Banner.Content>
              <Banner.Title>You're offline</Banner.Title>
              <Banner.Description>{overview.catalog.fetchedAt ? `Showing the catalog from ${formatRelativeTime(overview.catalog.fetchedAt, Date.now())}. ` : ""}Installs and updates need a connection.</Banner.Description>
            </Banner.Content>
          </Banner>
        ) : null}
        {bannerError ? (
          <Banner tone="error">
            <Banner.Icon />
            <Banner.Content>{bannerError.message}</Banner.Content>
            <Banner.Actions><Button size="sm" onClick={() => void retry()}>Retry</Button></Banner.Actions>
          </Banner>
        ) : null}
        {openError ? (
          <Banner tone="error">
            <Banner.Icon />
            <Banner.Content>{openError}</Banner.Content>
            <Banner.Dismiss onClick={() => setOpenError(null)} />
          </Banner>
        ) : null}
        <AppsScreen
          overview={overview}
          operations={operations}
          api={api}
          refresh={refresh}
          onOpenLogs={openLogs}
          onReveal={(app) => openOutside("the folder", () => api.reveal(app))}
          actions={actions}
          cancellation={cancellation}
          refreshError={error?.source === "refresh" ? error.message : null}
          online={online}
        />
      </main>
      <StatusBar label="LumaCloud status">
        <StatusBar.Start>
          <SelfUpdateStatus
            overview={overview}
            api={api}
            online={online}
            onOpenLogs={openLogs}
            onOpenDownloadPage={(version) => openOutside("the download page", () => api.openReleaseNotes("cloud", version))}
          />
        </StatusBar.Start>
        <StatusBar.End>
          <StatusFigures
            network={online ? "online" : "offline"}
            cpuPercent={figures?.cpuPercent}
            memoryBytes={figures?.memoryBytes}
          />
        </StatusBar.End>
      </StatusBar>

      <SettingsDialog open={dialog === "settings"} onClose={() => setDialog(null)} overview={overview} api={api} />
      <ActivityDialog
        open={dialog === "activity"}
        onClose={() => setDialog(null)}
        operations={operations}
        grants={overview.settings.grants}
        loading={operationsLoading}
        failed={operationsError !== null}
        onRetryLoad={() => void retry()}
        api={api}
        actions={actions}
      />
    </div>
  );
}
