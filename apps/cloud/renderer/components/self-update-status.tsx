import { useState } from "react";
import { Button, Spinner, StatusBar, Tooltip } from "@lumacast/ui";
import { suiteApp } from "@lumacast/suite";
import type { CloudDesktopAPI, SuiteOverview } from "../../shared/desktop-api";
import { selfUpdateNotice, selfUpdateView, type Notice, type SelfUpdateAction } from "../presentation";
import { NoticeButton } from "./notice-button";
import { VersionsDialog } from "./versions-dialog";

interface SelfUpdateStatusProps {
  overview: SuiteOverview;
  api: CloudDesktopAPI;
  online: boolean;
  onOpenLogs: () => void;
  onOpenDownloadPage: (version: string) => void;
}

/** LumaCloud's own version, its release notes and its update, at the start of the status bar. */
export function SelfUpdateStatus({ overview, api, online, onOpenLogs, onOpenDownloadPage }: SelfUpdateStatusProps) {
  const [versionsOpen, setVersionsOpen] = useState(false);
  const { selfUpdate } = overview;
  const { cloudVersion } = overview.host;
  const { availableVersion } = selfUpdate;
  const { label, action, busy, announcement } = selfUpdateView(selfUpdate);
  const notice = selfUpdateNotice(selfUpdate);

  function run(next: SelfUpdateAction): void {
    // A failure arrives as the self-update state, and shows as the notice.
    const ignore = () => {};
    switch (next) {
      case "check":
        api.checkForSelfUpdate().catch(ignore);
        break;
      case "download":
        api.downloadSelfUpdate().catch(ignore);
        break;
      case "restart":
        api.installSelfUpdate().catch(ignore);
        break;
      case "open-download-page":
        if (availableVersion) onOpenDownloadPage(availableVersion);
        break;
    }
  }

  return (
    <>
      <Tooltip content="Versions and Release Notes" align="start">
        <StatusBar.Item aria-haspopup="dialog" className="overflow-hidden" onClick={() => setVersionsOpen(true)}>LumaCloud {cloudVersion}</StatusBar.Item>
      </Tooltip>
      <StatusBar.Divider />
      {action ? (
        <Tooltip content={availableVersion ? `LumaCloud ${availableVersion}` : null}>
          <Button
            size="sm"
            variant={action === "check" ? "outline" : "primary"}
            disabled={action === "download" && !online}
            onClick={() => run(action)}
          >
            {label}
          </Button>
        </Tooltip>
      ) : (
        // The percentage changes too often to be spoken; the announcement below covers it.
        <StatusBar.Item live={!announcement} className="tabular-nums">
          {busy ? <Spinner size="sm" /> : null}
          {label}
        </StatusBar.Item>
      )}
      <span role="status" className="sr-only">{announcement}</span>
      {notice ? (
        <SelfUpdateNotice
          notice={notice}
          onRetry={action && action !== "open-download-page" ? () => run(action) : null}
          retryDisabled={action === "download" && !online}
          onOpenLogs={onOpenLogs}
        />
      ) : null}
      <VersionsDialog
        open={versionsOpen}
        descriptor={suiteApp("cloud")}
        installedVersion={cloudVersion}
        knownReleases={overview.apps.find((state) => state.app === "cloud")?.releases ?? []}
        readOnly
        api={api}
        onClose={() => setVersionsOpen(false)}
        onSelectVersion={() => {}}
      />
    </>
  );
}

/** Mounted for one failure, so a dismissal ends with it and the next failure shows again. */
function SelfUpdateNotice({ notice, onRetry, retryDisabled, onOpenLogs }: {
  notice: Notice;
  onRetry: (() => void) | null;
  retryDisabled: boolean;
  onOpenLogs: () => void;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <NoticeButton
      notice={notice}
      size="sm"
      variant="outline"
      menuSide="top"
      actions={[
        ...(onRetry ? [{ id: "retry", label: "Retry", disabled: retryDisabled, onSelect: onRetry }] : []),
        { id: "logs", label: "Open Logs", onSelect: onOpenLogs },
        { id: "dismiss", label: "Dismiss", onSelect: () => setDismissed(true) },
      ]}
    />
  );
}
