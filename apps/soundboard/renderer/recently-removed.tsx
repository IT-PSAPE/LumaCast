import { VinylRecord, SpeakerHigh } from '@phosphor-icons/react';
import { formatRelativeAge } from "@lumacast/kernel";
import { Button, EmptyState, Label, ListRow, Modal } from "@lumacast/ui";
import type { RemovedItem } from "../shared/desktop-api";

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
    <Modal open={open} onClose={onClose}   size="sm"><Modal.Header><Modal.Title>Recently removed</Modal.Title><Modal.Description>Removed sounds and boards are kept for 30 days.</Modal.Description></Modal.Header>
      {items.length === 0 ? (
        <EmptyState.Root>
          <EmptyState.Icon><SpeakerHigh size={22} /></EmptyState.Icon>
          <EmptyState.Title>Nothing to restore</EmptyState.Title>
        </EmptyState.Root>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {items.map((item) => (
            <li key={item.id}>
              <ListRow actions="always">
                <ListRow.Leading>
                  {item.kind === "board" ? <VinylRecord size={17} /> : <SpeakerHigh size={17} />}
                </ListRow.Leading>
                <ListRow.Content>
                  <Label.sm tone="primary" title={item.name}>{item.name}</Label.sm>
                  <Label.xs tone="muted" className="w-full">{detail(item)} · {formatRelativeAge(item.removedAt, now)}</Label.xs>
                </ListRow.Content>
                <ListRow.Actions>
                  <Button size="sm" label={`Restore ${item.name}`} disabled={busy} onClick={() => onRestore(item)}>Restore</Button>
                </ListRow.Actions>
              </ListRow>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
