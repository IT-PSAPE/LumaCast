import { useRef, useState } from "react";
import { FolderOpen, CaretUp, FileImage } from '@phosphor-icons/react';
import { Label, ListRow, Button } from "@lumacast/ui";
import type { FolderListing } from "../shared/photo-command";
export function FolderBrowser({
  onImport,
  onError,
}: {
  onImport: (paths: string[]) => Promise<unknown>;
  onError: (message: string) => void;
}) {
  const [listing, setListing] = useState<FolderListing | null>(null),
    [loading, setLoading] = useState(false);
  const pending = useRef(false);
  async function perform(operation: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    try {
      await operation();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }
  async function browse(path?: string) {
    await perform(async () => {
      const root = path ?? (await window.lumaflux.chooseDirectory());
      if (root)
        setListing(
          await window.lumaflux.command("browse_folder", { path: root }),
        );
    });
  }
  async function importPaths(paths: string[]) {
    await perform(async () => {
      await onImport(paths);
    });
  }
  return (
    <div className="flex min-h-0 flex-col gap-1.5 p-2">
      <Button size="sm" disabled={loading} onClick={() => void browse()}>
        <FolderOpen size={13} />
        Explore folders
      </Button>
      {listing && (
        <>
          <div className="flex items-center gap-1 [&_span]:truncate [&_span]:text-annotation" title={listing.path}>
            <Button.Icon
              size="sm"
              aria-label="Parent folder"
              disabled={listing.parent === listing.path || loading}
              onClick={() => void browse(listing.parent)}
            >
              <CaretUp size={14} />
            </Button.Icon>
            <span>{listing.path}</span>
          </div>
          <div className="max-h-[35vh] overflow-auto">
            {listing.folders.map((f) => (
              <ListRow
                as="button"
                density="compact"
                key={f.path}
                disabled={loading}
                onClick={() => void browse(f.path)}
              >
                <ListRow.Leading>
                  <FolderOpen size={13} />
                </ListRow.Leading>
                <ListRow.Content><Label.xs tone="primary">{f.name}</Label.xs></ListRow.Content>
              </ListRow>
            ))}
            {listing.files.map((f) => (
              <ListRow
                as="button"
                density="compact"
                key={f.path}
                disabled={loading}
                onClick={() =>
                  void importPaths([f.path])
                }
              >
                <ListRow.Leading>
                  <FileImage size={13} />
                </ListRow.Leading>
                <ListRow.Content><Label.xs tone="primary" title={`Import ${f.name}`}>{f.name}</Label.xs></ListRow.Content>
              </ListRow>
            ))}
            {!listing.files.length && !listing.folders.length && (
              <p className="text-tertiary">No supported photos or folders.</p>
            )}
          </div>
          <Button
            size="sm"
            fullWidth
            disabled={loading}
            onClick={() =>
              void importPaths([listing.path])
            }
          >
            Import this folder
          </Button>
        </>
      )}
    </div>
  );
}
