import type { KeyboardEvent, ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import { Label, ListRow, type ListRowSurfaceProps } from '@lumacast/ui';
import { useSortableItem } from '@renderer/components/layout/sortable-list';

interface SortableStepRowProps {
  id: Id;
  icon: ReactNode;
  label: string;
  isSelected: boolean;
  disabled: boolean;
  onSelect: () => void;
  /** What sits inside the step, so it moves with the step when this row is dragged. */
  children?: ReactNode;
}

export function SortableStepRow({ id, icon, label, isSelected, disabled, onSelect, children }: SortableStepRowProps) {
  const { containerRef, containerStyle, handleProps } = useSortableItem(id, disabled);

  // The ListRow surface is the single tab stop and carries the dnd-kit
  // attributes and listeners. Space lifts the row only when the surface itself
  // has focus; Enter falls through to the surface's own click (select).
  const { onKeyDown: dragKeyDown, ...dragActivatorProps } = handleProps as ListRowSurfaceProps;
  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget || event.key !== ' ') return;
    if (event.repeat || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
      event.preventDefault();
      return;
    }
    dragKeyDown?.(event);
    event.preventDefault();
  }

  return (
    <div ref={containerRef} style={containerStyle} className="flex flex-col gap-0.5">
      <ListRow
        density="compact"
        selected={isSelected}
        onClick={onSelect}
        title={label}
        surfaceProps={{
          'data-automation-step-id': id,
          ...(!disabled ? { ...dragActivatorProps, onKeyDown: handleKeyDown, className: 'cursor-grab active:cursor-grabbing' } : {}),
        }}
      >
        <ListRow.Leading><span aria-hidden="true" className="flex *:size-icon-md">{icon}</span></ListRow.Leading>
        <ListRow.Content><Label.md>{label}</Label.md></ListRow.Content>
      </ListRow>
      {children}
    </div>
  );
}
