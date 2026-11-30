import { Check, Playlist } from '@phosphor-icons/react';
import { ItemIcon } from '@renderer/components/display/entity-icon';
import { EmptyState, Label, ListRow } from '@lumacast/ui';
import type { Row } from './import-export-shared';

export function RowList({
  rows,
  isSelected,
  onToggle,
  emptyMessage,
}: {
  rows: Row[];
  isSelected: (row: Row) => boolean;
  onToggle: (row: Row) => void;
  emptyMessage: string;
}) {
  if (rows.length === 0) {
    return (
      <EmptyState.Root variant="dropzone">
        <EmptyState.Title>{emptyMessage}</EmptyState.Title>
      </EmptyState.Root>
    );
  }

  return (
    <div className="flex max-h-96 flex-col gap-0.5 overflow-y-auto rounded-control border border-primary bg-secondary p-1">
      {rows.map((row) => (
        <ListRow
          key={`${row.kind}:${row.id}`}
          density="compact"
          selected={isSelected(row)}
          onClick={() => onToggle(row)}
        >
          <ListRow.Leading>
            {row.kind === 'playlist' ? <Playlist className="size-icon-sm" /> : <ItemIcon entity={row.item.type} />}
          </ListRow.Leading>
          <ListRow.Content><Label.sm>{row.title}</Label.sm></ListRow.Content>
          <ListRow.Trailing>
            <Label.xs tone="muted" className="uppercase">
              {row.kind === 'item' ? row.item.type : 'playlist'}
            </Label.xs>
          </ListRow.Trailing>
          {isSelected(row) ? <ListRow.Trailing><Check className="size-icon-xs text-brand" /></ListRow.Trailing> : null}
        </ListRow>
      ))}
    </div>
  );
}
