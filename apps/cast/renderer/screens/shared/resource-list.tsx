import { Fragment, useCallback, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import { commitSelectedReorder, useMultiSelection, useMultiSelectionKeyHandler, type SelectionModifiers } from '@lumacast/selection';
import { SortableList, useSortableOrder, type SortableOrderCommit } from '@renderer/components/layout/sortable-list';
import { allowCollectionSelectionShortcut } from '@renderer/utils/collection-shortcuts';
import { useCollectionPanelShortcuts } from '@renderer/utils/use-collection-panel-shortcuts';
import { menuCommandClaimRegistry } from '@lumacast/commands';
import { handleEditorListNavigation, isEditorListDragging } from './editor-list-navigation';

const resourceId = (item: { id: Id }) => item.id;

export interface ResourceRowProps {
  isActive: boolean;
  selection: ReturnType<typeof useMultiSelection>;
  onSelect: (event: ReactMouseEvent<HTMLElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
}

interface ResourceListProps<T extends { id: Id }> {
  items: T[];
  currentId: Id | null;
  /** Keys the multi-selection; lists that sit side by side need different scopes. */
  scope: string;
  ariaLabel: string;
  reorder: (id: Id, index: number) => Promise<unknown>;
  /** Opens the clicked resource in the editor. Modified clicks only adjust the selection. */
  onOpen: (id: Id) => void;
  renderRow: (item: T, row: ResourceRowProps) => ReactNode;
}

/** The sortable, multi-selectable list on the left of the overlay, stage and theme editors. */
export function ResourceList<T extends { id: Id }>({ items: sourceItems, currentId, scope, ariaLabel, reorder, onOpen, renderRow }: ResourceListProps<T>) {
  const selection = useMultiSelection(sourceItems.map((item) => item.id), scope);
  const selectItem = selection.select;
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selection.selectedIds.size,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
  });
  const { panelRef, onFocus, onBlur } = useCollectionPanelShortcuts({
    visibleIds: sourceItems.map((item) => item.id),
    selectedIds: selection.selectedIds,
    currentId,
    onSelectAll: selection.selectAll,
    onClearSelection: selection.clearSelection,
  });

  const commitReorder = useCallback(
    // Unguarded: a rejection is what reverts the optimistic order.
    (change: SortableOrderCommit) => commitSelectedReorder(change, reorder),
    [reorder],
  );

  const { items, dnd } = useSortableOrder({
    items: sourceItems,
    getId: resourceId,
    commit: commitReorder,
    selectedIds: selection.selectedIds,
  });

  const handleSelect = useCallback((id: Id, event: ReactMouseEvent<HTMLElement>) => {
    const modifiers: SelectionModifiers = { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
    selectItem(id, modifiers);
    if (!modifiers.shiftKey && !modifiers.metaKey && !modifiers.ctrlKey) onOpen(id);
  }, [onOpen, selectItem]);

  const handleContextMenu = useCallback((id: Id, event: ReactMouseEvent<HTMLElement>) => {
    const modifiers: SelectionModifiers = { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
    if (modifiers.shiftKey || modifiers.metaKey || modifiers.ctrlKey) {
      selectItem(id, modifiers);
    } else if (!selection.selectedIds.has(id)) {
      selectItem(id);
      onOpen(id);
    }
  }, [onOpen, selectItem, selection.selectedIds]);

  return (
    <SortableList.Root {...dnd}>
      <div
        ref={panelRef}
        className="grid min-w-0 grid-cols-1 content-start gap-1"
        role="grid"
        tabIndex={-1}
        aria-label={ariaLabel}
        data-shortcut-panel="resources"
        onFocusCapture={onFocus}
        onBlurCapture={onBlur}
        onKeyDown={(event) => {
          if (isEditorListDragging()) return;
          if (handleEditorListNavigation(event, items, currentId, (id) => {
            selectItem(id);
            onOpen(id);
          })) return;
          if (event.defaultPrevented || !allowCollectionSelectionShortcut(event)) return;
          const target = event.target;
          if (target instanceof HTMLElement && target.closest('button, input, textarea, select, [contenteditable], [role="menuitem"]')) return;
          handleSelectionKeys(event);
          if (event.defaultPrevented) menuCommandClaimRegistry.claim(event.key === 'Escape' ? 'edit.clearSelection' : 'edit.selectAll');
        }}
      >
        {items.map((item) => (
          <Fragment key={item.id}>
            {renderRow(item, {
              isActive: item.id === currentId,
              selection,
              onSelect: (event) => handleSelect(item.id, event),
              onContextMenu: (event) => handleContextMenu(item.id, event),
            })}
          </Fragment>
        ))}
      </div>
    </SortableList.Root>
  );
}
