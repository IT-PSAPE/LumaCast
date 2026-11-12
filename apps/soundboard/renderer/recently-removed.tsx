import { Disc3, Volume2 } from "lucide-react";
import { Button, EmptyState, Modal } from "@lumacast/ui";
import type { RemovedItem } from "../shared/desktop-api";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function removedAgo(removedAt: number, now: number): string {
  const elapsed = Math.max(0, now - removedAt);
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  const days = Math.floor(elapsed / DAY);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

function detail(item: RemovedItem): string {
  if (item.kind === "board") return `Board with ${item.soundCount ?? 0} ${item.soundCount === 1 ? "sound" : "sounds"}`;
  return item.boardName ? `Sound from “${item.boardName}”` : "Sound";
}

// Removals stay in the app trash for 30 days, including across restarts. This is the only place
// a removal from an earlier session can be restored.
export function RecentlyRemoved({ open, items, busy, now, onClose, onRestore }: {
  open: boolean; items: readonly RemovedItem[]; busy: boolean; now: number; onClose: () => void; onRestore: (item: RemovedItem) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} title="Recently removed" description="Removed sounds and boards are kept for 30 days." size="sm">
      {items.length === 0 ? (
        <EmptyState.Root>
          <EmptyState.Icon><Volume2 size={22} /></EmptyState.Icon>
          <EmptyState.Title>Nothing to restore</EmptyState.Title>
        </EmptyState.Root>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {items.map((item) => (
            <li key={item.id} className="flex items-center gap-3 rounded-surface border border-secondary px-3 py-2">
              {item.kind === "board" ? <Disc3 size={17} className="shrink-0 text-tertiary" /> : <Volume2 size={17} className="shrink-0 text-tertiary" />}
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-sm font-semibold text-primary" title={item.name}>{item.name}</p>
                <p className="m-0 truncate text-xs text-tertiary">{detail(item)} · {removedAgo(item.removedAt, now)}</p>
              </div>
              <Button size="sm" label={`Restore ${item.name}`} disabled={busy} onClick={() => onRestore(item)}>Restore</Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
