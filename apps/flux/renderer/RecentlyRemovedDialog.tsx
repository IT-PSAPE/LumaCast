import { Button, Modal } from "@lumacast/ui";
import type { RemovedBatch } from "@lumacast/photo-model";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NAMES_SHOWN = 3;

export function removedAgo(removedAt: string, now: number): string {
  const elapsed = Math.max(0, now - Date.parse(removedAt));
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  const days = Math.floor(elapsed / DAY);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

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
  onRestore: (batch: RemovedBatch) => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Recently removed"
      description="Photos removed from the library are kept, with their edits, for 30 days. Original files are never deleted."
      size="sm"
    >
      {batches.length === 0 ? (
        <p className="text-secondary paragraph-sm">Nothing to restore.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {batches.map((batch) => (
            <li key={batch.id} className="flex items-center gap-3 rounded-container border border-secondary px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-primary label-sm" title={summary(batch)}>
                  {batch.photoIds.length} photo{batch.photoIds.length === 1 ? "" : "s"}
                </p>
                <p className="m-0 truncate text-tertiary label-xs">
                  {summary(batch)} · {removedAgo(batch.removedAt, now)}
                </p>
              </div>
              <Button
                size="sm"
                disabled={busy}
                aria-label={`Restore ${batch.photoIds.length} photo${batch.photoIds.length === 1 ? "" : "s"}, ${summary(batch)}`}
                onClick={() => onRestore(batch)}
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
