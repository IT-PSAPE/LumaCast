import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Id } from '@lumacast/kernel';
import { Thumbnail } from '@renderer/components/display/thumbnail';
import { useScrollAreaActiveItem } from '@renderer/components/layout/use-scroll-active-item';
import { ContextMenu, useContextMenuTrigger } from '@lumacast/ui';
import { useSortableItem } from '@renderer/components/layout/sortable-list';
import type { useMultiSelection } from '@lumacast/selection';
import type { Automation } from '@lumacast/automation';
import { FlowThumbnail } from '../../features/automation';

interface AutomationListItemBodyProps {
  automation: Automation;
  isActive: boolean;
  selection: ReturnType<typeof useMultiSelection>;
  onSelect: (event: ReactMouseEvent<HTMLElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onDuplicateMany: (ids: Id[]) => void;
  onDeleteMany: (ids: Id[]) => void;
}

export function AutomationListItemBody({ automation, isActive, selection, onSelect, onContextMenu, onDuplicate, onDelete, onDuplicateMany, onDeleteMany }: AutomationListItemBodyProps) {
  const activeRef = useScrollAreaActiveItem<HTMLDivElement>(isActive);
  const { ref: triggerRef, onContextMenu: triggerContextMenu, ...triggerHandlers } = useContextMenuTrigger();
  const { containerRef, containerStyle, handleProps } = useSortableItem(automation.id);
  const selectedCount = selection.actionIds(automation.id).length;

  function handleContextMenu(event: ReactMouseEvent<HTMLElement>) {
    onContextMenu(event);
    triggerContextMenu(event);
  }

  function handleDuplicate() {
    const ids = selection.actionIds(automation.id);
    if (ids.length > 1) onDuplicateMany(ids);
    else onDuplicate();
  }

  function handleDelete() {
    const ids = selection.actionIds(automation.id);
    if (ids.length > 1) onDeleteMany(ids);
    else onDelete();
  }

  return (
    <>
      <Thumbnail.Tile
        {...triggerHandlers}
        {...handleProps}
        ref={(node) => {
          activeRef.current = node;
          triggerRef(node);
          containerRef(node);
        }}
        style={containerStyle}
        className="cursor-grab active:cursor-grabbing"
        onClick={onSelect}
        onContextMenu={handleContextMenu}
        aria-selected={selection.selectedIds.has(automation.id)}
        selected={isActive || selection.selectedIds.has(automation.id)}
      >
        <Thumbnail.Body>
          <FlowThumbnail steps={automation.steps} />
        </Thumbnail.Body>
        <Thumbnail.Caption>
          <span className="min-w-0 truncate text-body-sm text-tertiary">{automation.name}</span>
        </Thumbnail.Caption>
      </Thumbnail.Tile>
      <ContextMenu.Portal>
        <ContextMenu.Menu>
          <ContextMenu.Item onSelect={handleDuplicate}>{selectedCount > 1 ? `Duplicate ${selectedCount} automations` : 'Duplicate'}</ContextMenu.Item>
          <ContextMenu.Separator />
          <ContextMenu.Item variant="destructive" onSelect={handleDelete}>{selectedCount > 1 ? `Delete ${selectedCount} automations` : 'Delete'}</ContextMenu.Item>
        </ContextMenu.Menu>
      </ContextMenu.Portal>
    </>
  );
}
