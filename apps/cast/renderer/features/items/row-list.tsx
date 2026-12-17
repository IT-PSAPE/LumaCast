import { ItemIcon } from '@renderer/components/display/entity-icon';
import { PlaylistIcon } from '@renderer/components/display/playlist-icon';
import { EmptyState, Label, ListRow, Check } from '@lumacast/ui';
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
            {row.kind === 'playlist' ? <PlaylistIcon icon={row.playlist.icon} /> : <ItemIcon entity={row.item.type} />}
          </ListRow.Leading>
          <ListRow.Content><Label.md>{row.title}</Label.md></ListRow.Content>
          <ListRow.Trailing>
            <span className="text-annotation uppercase text-tertiary">
              {row.kind === 'item' ? row.item.type : 'playlist'}
            </span>
          </ListRow.Trailing>
          {isSelected(row) ? <ListRow.Trailing><Check className="size-icon-sm text-brand" /></ListRow.Trailing> : null}
        </ListRow>
      ))}
    </div>
  );
}
