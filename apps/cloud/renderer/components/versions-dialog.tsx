import { useCallback, useEffect, useState } from "react";
import { Badge, Body, Button, EmptyState, Label, Modal, Spinner } from "@lumacast/ui";
import type { AppRelease, SuiteAppDescriptor } from "@lumacast/suite";
import type { CloudDesktopAPI } from "../../shared/desktop-api";
import { formatReleaseDate, versionAction } from "../presentation";
import { ReleaseNotes } from "./release-notes";

interface VersionsDialogProps {
  open: boolean;
  descriptor: SuiteAppDescriptor | null;
  installedVersion: string | null;
  /** The releases already in the overview: listed when a fresh fetch fails. */
  knownReleases: readonly AppRelease[];
  /** LumaCloud lists its own versions and notes but installs only through its updater. */
  readOnly?: boolean;
  /** No connection: installing is disabled and the dialog says why. */
  offline?: boolean;
  api: CloudDesktopAPI;
  onClose: () => void;
  onSelectVersion: (version: string) => void;
}

type Load = { status: "loading" } | { status: "ready"; releases: AppRelease[] } | { status: "failed" };

/** Every published version, newest first, with the notes fetched for it. */
export function VersionsDialog({
  open,
  descriptor,
  installedVersion,
  knownReleases,
  readOnly = false,
  offline = false,
  api,
  onClose,
  onSelectVersion,
}: VersionsDialogProps) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  const appId = descriptor?.id ?? null;

  useEffect(() => {
    if (!open || !appId) return undefined;
    let cancelled = false;
    setLoad({ status: "loading" });
    api.releases(appId).then(
      (releases) => { if (!cancelled) setLoad({ status: "ready", releases }); },
      () => { if (!cancelled) setLoad({ status: "failed" }); },
    );
    return () => { cancelled = true; };
  }, [open, appId, api, attempt]);

  if (!descriptor) return null;

  const releases = load.status === "ready" ? load.releases : load.status === "failed" ? [...knownReleases] : [];
  const installedListed = installedVersion !== null && releases.some((release) => release.version === installedVersion);

  return (
    <Modal open={open} onClose={onClose}>
      <Modal.Header><Modal.Title>{`${descriptor.productName} versions`}</Modal.Title></Modal.Header>
      <Modal.Body className="overflow-y-auto px-4 py-4">
        {load.status === "loading" ? (
          <div role="status" aria-label="Loading versions" className="flex justify-center py-6"><Spinner /></div>
        ) : (
          <div className="flex flex-col gap-5">
            {load.status === "failed" ? (
              <div role="alert" className="flex items-center justify-between gap-4">
                <Body.sm tone="secondary">Couldn't load release notes.</Body.sm>
                <Button size="sm" onClick={retry}>Retry</Button>
              </div>
            ) : null}
            {offline && !readOnly && releases.length > 0 ? (
              <Body.sm tone="muted">Offline. Reconnect to install another version.</Body.sm>
            ) : null}
            {installedVersion !== null && !installedListed && releases.length > 0 ? (
              <Body.sm tone="muted">{`Installed version ${installedVersion}`}</Body.sm>
            ) : null}
            {releases.length === 0 ? (
              <EmptyState.Root>
                <EmptyState.Title>No versions published yet</EmptyState.Title>
              </EmptyState.Root>
            ) : (
              <ul aria-label={`${descriptor.productName} versions`} className="m-0 flex list-none flex-col gap-5 p-0">
                {releases.map((release, index) => {
                  const action = readOnly ? null : versionAction(release, installedVersion, index === 0, descriptor.versionScheme);
                  const isInstalled = release.version === installedVersion;
                  const date = formatReleaseDate(release.publishedAt);
                  return (
                    <li key={release.tag} className="flex flex-col gap-2">
                      <div className="flex min-h-8 items-center justify-between gap-4">
                        <span className="flex min-w-0 items-center gap-2">
                          <Label.md tone="primary" weight="strong">{release.version}</Label.md>
                          {index === 0 ? <Badge tone="brand">Latest</Badge> : null}
                          {release.legacy ? <Badge>Legacy</Badge> : null}
                          {date ? <Label.sm tone="muted">{date}</Label.sm> : null}
                        </span>
                        {isInstalled ? (
                          <Label.sm tone="muted">Installed</Label.sm>
                        ) : action ? (
                          <Button
                            size="sm"
                            variant={action.emphasis ? "primary" : "default"}
                            disabled={offline}
                            onClick={() => onSelectVersion(release.version)}
                          >
                            {action.label}
                          </Button>
                        ) : null}
                      </div>
                      {release.notes ? <ReleaseNotes markdown={release.notes} /> : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </Modal.Body>
    </Modal>
  );
}
