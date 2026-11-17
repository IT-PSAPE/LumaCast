import { formatRelativeAge } from "@lumacast/kernel";
import { useEffect, useRef, useState } from "react";
import { Banner, Button, EmptyState, Label, ListRow, Modal } from "@lumacast/ui";
import type { RemovedBatch } from "@lumacast/photo-model";

const NAMES_SHOWN = 3;

function summary(batch: RemovedBatch): string {
  const more = batch.photoIds.length - Math.min(batch.names.length, NAMES_SHOWN);
  return `${batch.names.slice(0, NAMES_SHOWN).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** Photos removed from the library stay restorable, with their edits, for 30 days, across restarts. */
export function RecentlyRemovedDialog({
  open,
  batches,
  busy,
  now,
  onClose,
  onRestore,
}: {
  open: boolean;
  batches: readonly RemovedBatch[];
  busy: boolean;
  now: number;
  onClose: () => void;
  onRestore: (batch: RemovedBatch) => void | Promise<void>;
}) {
  const openGeneration = useRef(0);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  useEffect(() => {
    openGeneration.current += 1;
    if (open) setRestoreError(null);
  }, [open]);

  const restore = async (batch: RemovedBatch) => {
    const generation = openGeneration.current;
    setRestoreError(null);
    try {
      await onRestore(batch);
      if (generation === openGeneration.current) onClose();
    } catch (error) {
      if (generation === openGeneration.current) {
        setRestoreError(error instanceof Error ? error.message : "Could not restore these photos.");
      }
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
    ><Modal.Header><Modal.Title>Recently removed</Modal.Title><Modal.Description>Photos removed from the library are kept, with their edits, for 30 days. Original files are never deleted.</Modal.Description></Modal.Header>
      {restoreError ? <Banner tone="error" size="sm">{restoreError}</Banner> : null}
      {batches.length === 0 ? (
        <EmptyState.Root>
          <EmptyState.Title>Nothing to restore</EmptyState.Title>
        </EmptyState.Root>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {batches.map((batch) => (
            <li key={batch.id}>
              <ListRow actions="always">
                <ListRow.Content className="py-1">
                  <Label.sm tone="primary" title={summary(batch)}>{batch.photoIds.length} photo{batch.photoIds.length === 1 ? "" : "s"}</Label.sm>
                  <Label.xs tone="muted" className="w-full">{summary(batch)} · {formatRelativeAge(Date.parse(batch.removedAt), now)}</Label.xs>
                </ListRow.Content>
                <ListRow.Actions>
                  <Button
                    size="sm"
                    disabled={busy}
                    aria-label={`Restore ${batch.photoIds.length} photo${batch.photoIds.length === 1 ? "" : "s"}, ${summary(batch)}`}
                    onClick={() => void restore(batch)}
                  >
                    Restore
                  </Button>
                </ListRow.Actions>
              </ListRow>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
