import { useEffect, useState } from "react";
import { Badge, EmptyState, Modal, Button } from "@lumacast/ui";
import type { AppRelease, SuiteAppDescriptor } from "@lumacast/suite";
import type { CloudDesktopAPI } from "../../shared/desktop-api";
import { versionActionLabel } from "../presentation";

interface VersionsDialogProps {
  open: boolean;
  descriptor: SuiteAppDescriptor | null;
  installedVersion: string | null;
  /** No connection: installing is disabled and the dialog says why. */
  offline?: boolean;
  api: CloudDesktopAPI;
  onClose: () => void;
  onSelectVersion: (version: string) => void;
}

export function VersionsDialog({
  open,
  descriptor,
  installedVersion,
  offline = false,
  api,
  onClose,
  onSelectVersion,
}: VersionsDialogProps) {
  const [releases, setReleases] = useState<AppRelease[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !descriptor) return undefined;

    let cancelled = false;
    setLoading(true);
    void api.releases(descriptor.id).then((next) => {
      if (cancelled) return;
      setReleases(next);
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [open, descriptor, api]);

  if (!descriptor) return null;

  const showInstalledVersion = !loading && installedVersion !== null
    && !releases.some((release) => release.version === installedVersion);

  return (
    <Modal
      open={open}
      onClose={onClose}

    ><Modal.Header><Modal.Title>{`${descriptor.productName} versions`}</Modal.Title></Modal.Header>
      {showInstalledVersion ? (
        <p className="mb-2 paragraph-xs text-tertiary">
          {installedVersion ? `Installed version ${installedVersion}` : "Installed version unknown"}
        </p>
      ) : null}
      {loading ? (
        <p className="paragraph-sm text-tertiary">Loading…</p>
      ) : releases.length === 0 ? (
        <EmptyState.Root>
          <EmptyState.Title>No releases available</EmptyState.Title>
        </EmptyState.Root>
      ) : (
        <>
        {offline ? (
          <p className="paragraph-xs mb-2 text-tertiary">Offline. Reconnect to install or change versions.</p>
        ) : null}
        <ul className="flex flex-col gap-1">
          {releases.map((release, index) => {
            const isInstalled = release.version === installedVersion;
            return (
              <li
                key={release.tag}
                className="flex items-center justify-between gap-3 rounded-control px-2 py-2 hover:bg-secondary"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="label-sm text-primary">
                      {release.version}
                    </span>
                    {index === 0 ? <Badge tone="brand">Latest</Badge> : null}
                    {release.legacy ? <Badge>Legacy</Badge> : null}
                    {isInstalled ? (
                      <Badge tone="success">Installed</Badge>
                    ) : null}
                  </div>
                  <span className="paragraph-xs text-tertiary">
                    {release.publishedAt
                      ? new Date(release.publishedAt).toLocaleDateString()
                      : "Unknown date"}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      void api.openReleaseNotes(descriptor.id, release.version);
                    }}
                  >
                    Notes
                  </Button>
                  <Button
                    disabled={offline}
                    onClick={() => onSelectVersion(release.version)}
                  >
                    {versionActionLabel(
                      release,
                      installedVersion,
                      descriptor.versionScheme,
                    )}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
        </>
      )}
    </Modal>
  );
}
