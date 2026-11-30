import { DotsSixVertical } from '@phosphor-icons/react';
import { Label, ListRow, type ListRowSurfaceProps } from '@lumacast/ui';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { CUE_KIND_LABELS, describeCue } from '@lumacast/automation';
import { useSortableItem } from '@renderer/components/layout/sortable-list';
import type { MacroEditorCueRow } from './screen-context';

interface SortableLayerRowProps {
  row: MacroEditorCueRow;
  isSelected: boolean;
  onSelect: (rowId: string) => void;
}

export function SortableLayerRow({ row, isSelected, onSelect }: SortableLayerRowProps) {
  const { overlays, stages, mediaAssets, macros } = useProjectContent();
  const { containerRef, containerStyle, handleProps } = useSortableItem(row.localId);

  const label = row.link
    ? describeCue(row.link.cue, { overlays, stages, mediaAssets, macros })
    : row.draftKind
    ? CUE_KIND_LABELS[row.draftKind]
    : 'Unconfigured cue';

  // The ListRow surface is the single tab stop and carries the dnd-kit
  // attributes and listeners. Space lifts the row only when the surface itself
  // has focus; Enter falls through to the surface's own click (select).
  const { onKeyDown: dragKeyDown, ...dragActivatorProps } = handleProps as ListRowSurfaceProps;
  function handleKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget || event.key !== ' ') return;
    dragKeyDown?.(event);
    event.preventDefault();
  }

  return (
    <div ref={containerRef} style={containerStyle}>
      <ListRow
        density="compact"
        selected={isSelected}
        onClick={() => onSelect(row.localId)}
        surfaceProps={{ ...dragActivatorProps, onKeyDown: handleKeyDown, className: 'cursor-grab active:cursor-grabbing' }}
      >
        <ListRow.Leading><DotsSixVertical className="size-icon-sm" aria-hidden="true" /></ListRow.Leading>
        <ListRow.Content><Label.sm>{label}</Label.sm></ListRow.Content>
      </ListRow>
    </div>
  );
}
