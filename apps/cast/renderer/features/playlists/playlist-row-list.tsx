import { useCallback, useRef, useState, type KeyboardEvent } from 'react';
import type { Id } from '@lumacast/kernel';
import type { PlaylistRow } from '@lumacast/composition';
import { getPlaylistEntryItemRef } from '@lumacast/composition';
import { useNavigation } from '../../contexts/navigation-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { SortableList, useSortableOrder, VIRTUALIZED_SORTABLE_MEASURING } from '../../components/layout/sortable-list';
import { commitSelectedReorder } from '@lumacast/selection';
import { EmptyState, useConfirm } from '@lumacast/ui';
import { hasItemDragData, readItemDragData } from '../../utils/item-drag';
import { DropIndicator } from './drop-indicator';
import { SeparatorRow } from './separator-row';
import { PlaylistItemRow } from './playlist-item-row';
import { VirtualizedList } from '../../components/layout/virtualized-list';
import { useMultiSelection, useMultiSelectionKeyHandler } from '@lumacast/selection';
import type { SortableOrderCommit } from '../../components/layout/sortable-list';
import type { PlaylistRowSelectionProps } from './row-selection-props';
import { useSlides } from '../../contexts/slide-context';
import { adjacentCollectionIndex, allowCollectionSelectionShortcut, consumeCollectionShortcut, getCollectionShortcut } from '@renderer/utils/collection-shortcuts';
import { useCollectionPanelShortcuts } from '@renderer/utils/use-collection-panel-shortcuts';

const PLAYLIST_ROW_ESTIMATE = 32;
const playlistRowId = (row: PlaylistRow) => row.id;

function moveSelectionOnePosition(ids: Id[], selected: ReadonlySet<Id>, direction: 'up' | 'down'): Id[] {
  const next = ids.slice();
  if (direction === 'up') {
    for (let index = 1; index < next.length; index += 1) {
      if (selected.has(next[index]) && !selected.has(next[index - 1])) {
        [next[index - 1], next[index]] = [next[index], next[index - 1]];
      }
    }
  } else {
    for (let index = next.length - 2; index >= 0; index -= 1) {
      if (selected.has(next[index]) && !selected.has(next[index + 1])) {
        [next[index], next[index + 1]] = [next[index + 1], next[index]];
      }
    }
  }
  return next;
}

export function PlaylistRowList({
  rows: persistedRows,
  playlistId,
  getScrollElement,
}: {
  rows: PlaylistRow[];
  playlistId: Id;
  getScrollElement: () => HTMLElement | null;
}) {
  const { addItemToPlaylist, movePlaylistRow, removePlaylistRow, currentPlaylistEntryId } = useNavigation();
  const { selectPlaylistEntry } = useSlides();
  const { resolveItemRef } = useProjectContent();
  const getRowLabel = useCallback((id: Id) => {
    const row = persistedRows.find((candidate) => candidate.id === id);
    if (!row) return null;
    return row.kind === 'separator' ? row.label : resolveItemRef(getPlaylistEntryItemRef(row))?.title ?? null;
  }, [persistedRows, resolveItemRef]);
  const confirm = useConfirm();
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const virtualScrollToIndexRef = useRef<((index: number) => void) | null>(null);
  const scrollToIndex = useCallback((index: number) => {
    virtualScrollToIndexRef.current?.(index);
  }, []);
  const orderedRowIds = persistedRows.map(playlistRowId);
  const selection = useMultiSelection(orderedRowIds, `playlist-rows:${playlistId}`);
  const { panelRef, onFocus, onBlur, handlePanelShortcut } = useCollectionPanelShortcuts({
    visibleIds: orderedRowIds, selectedIds: selection.selectedIds, currentId: currentPlaylistEntryId, canRename: true,
    onSelectAll: selection.selectAll, onClearSelection: selection.clearSelection,
    onToggle: (id) => selection.select(id, { ctrlKey: true }),
  });
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selection.selectedIds.size,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
  });

  function getActionRows(clickedId: Id): PlaylistRow[] {
    const byId = new Map(persistedRows.map((row) => [row.id, row]));
    return selection.actionIds(clickedId).flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
  }

  function retainSelection(ids: readonly Id[]) {
    const pending = new Set(ids);
    const visible = orderedRowIds.filter((id) => pending.has(id));
    selection.clearSelection();
    visible.forEach((id, index) => selection.select(id, index === 0 ? {} : { ctrlKey: true }));
  }

  async function handleRemoveRows(targetRows: readonly PlaylistRow[]) {
    const ok = await confirm({
      title: `Remove ${targetRows.length} rows from playlist?`,
      description: 'Selected entries and separators will be removed from this playlist. The items themselves remain.',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (!ok) return;

    for (let index = 0; index < targetRows.length; index += 1) {
      try {
        await removePlaylistRow(targetRows[index].id);
      } catch {
        retainSelection(targetRows.slice(index).map((row) => row.id));
        return;
      }
    }
    selection.clearSelection();
  }

  async function handleMoveRows(targetRows: readonly PlaylistRow[], direction: 'up' | 'down') {
    const beforeIds = rows.map(playlistRowId);
    const selectedIds = new Set(targetRows.map((row) => row.id));
    const orderedIds = moveSelectionOnePosition(beforeIds, selectedIds, direction);
    if (orderedIds.every((id, index) => id === beforeIds[index])) return;
    const targetIndexes = new Map(orderedIds.map((id, index) => [id, index]));
    const operationOrder = targetRows.map((row) => row.id).sort((left, right) => (targetIndexes.get(left) ?? 0) - (targetIndexes.get(right) ?? 0));
    if (direction === 'down') operationOrder.reverse();
    for (let index = 0; index < operationOrder.length; index += 1) {
      try {
        const id = operationOrder[index];
        await movePlaylistRow(id, targetIndexes.get(id) ?? 0);
      } catch {
        retainSelection(operationOrder.slice(index));
        return;
      }
    }
  }

  // Separators are ordinary rows in the flat list (#219 decision D5), so a
  // reorder is one op for either kind and any drop index is legal — there is no
  // container to fall outside of.
  const commitReorder = useCallback(
    // Unguarded on purpose: useSortableOrder reverts on rejection.
    (change: SortableOrderCommit) => commitSelectedReorder(change, movePlaylistRow),
    [movePlaylistRow],
  );

  const { items: rows, dnd } = useSortableOrder({
    items: persistedRows,
    getId: playlistRowId,
    commit: commitReorder,
    selectedIds: selection.selectedIds,
    // An in-progress drag from the bin owns the pointer; reordering during it
    // would fight the insertion indicator for the same gesture.
    disabled: dropIndex !== null,
  });
  const activeRowIndex = dnd.activeId ? rows.findIndex((row) => row.id === dnd.activeId) : -1;
  const activeRow = activeRowIndex === -1 ? null : rows[activeRowIndex];

  function handlePlaylistKeys(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (event.defaultPrevented || !(target instanceof HTMLElement)
      || target.closest('input, textarea, select, button, [contenteditable="true"]')) return;
    if (handlePanelShortcut(event)) return;
    const shortcut = getCollectionShortcut(event);
    if (shortcut === 'previous' || shortcut === 'next') {
      consumeCollectionShortcut(event, shortcut);
      if (dnd.activeId) return;
      const focusedId = target.closest<HTMLElement>('[data-playlist-row-id]')?.dataset.playlistRowId ?? currentPlaylistEntryId;
      const index = adjacentCollectionIndex(
        rows,
        rows.findIndex((row) => row.id === focusedId),
        shortcut,
        (row) => row.kind !== 'separator',
      );
      if (index === null) return;
      selection.select(rows[index].id);
      selectPlaylistEntry(rows[index].id);
      event.currentTarget.focus({ preventScroll: true });
      scrollToIndex(index);
      return;
    }
    if (allowCollectionSelectionShortcut(event)) handleSelectionKeys(event);
  }

  // Container handlers (empty content, end-of-list gap) only seed an initial
  // dropIndex when nothing is set yet — they never overwrite a value a
  // row-level handler already chose. Without this, positioning the indicator
  // on a specific row would snap back to the end the moment the cursor
  // crossed a gap between rows.
  function handleContainerDragOver(event: React.DragEvent<HTMLDivElement>) {
    if (!hasItemDragData(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropIndex((prev) => prev ?? rows.length);
  }

  function handleRowDragOver(index: number, event: React.DragEvent<HTMLElement>) {
    if (!hasItemDragData(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    const bounds = event.currentTarget.getBoundingClientRect();
    const isAfter = event.clientY > bounds.top + bounds.height / 2;
    setDropIndex(isAfter ? index + 1 : index);
  }

  function handleDragLeave(event: React.DragEvent<HTMLElement>) {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
    setDropIndex(null);
  }

  function handleDrop(event: React.DragEvent<HTMLElement>) {
    if (!hasItemDragData(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();

    const itemRef = readItemDragData(event.dataTransfer);
    const nextDropIndex = dropIndex ?? rows.length;
    setDropIndex(null);
    if (!itemRef) return;

    // addItemToPlaylist rejects when the item no longer exists (#214), which
    // a drop can race. mutatePatch has already reported the failure, so
    // absorb the rethrow here.
    void addItemToPlaylist(playlistId, itemRef, nextDropIndex).catch(() => undefined);
  }

  if (rows.length === 0) {
    return (
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The focusable playlist region owns its shortcuts and drop target.
      <div
        data-testid="playlist-row-drop-surface"
        ref={panelRef} onFocus={onFocus} onBlur={onBlur}
        data-shortcut-panel="playlist" tabIndex={-1} aria-label="Playlist items" role="region"
        className="h-full min-h-0 p-2"
        onKeyDown={handlePlaylistKeys}
        onDragOver={handleContainerDragOver}
        onDrop={handleDrop}
        onDragLeave={handleDragLeave}
      >
        <EmptyState.Root fill>
          <EmptyState.Title>No items yet</EmptyState.Title>
          <EmptyState.Description>Drag an item from the bin to add it here.</EmptyState.Description>
        </EmptyState.Root>
      </div>
    );
  }

  return (
    <SortableList.Root
      {...dnd}
      getItemLabel={getRowLabel}
      measuring={VIRTUALIZED_SORTABLE_MEASURING}
      activeId={dnd.activeId}
      virtualizedKeyboard={{
        onMoveToIndex: dnd.onKeyboardMoveToIndex,
        scrollToIndex,
      }}
      dragOverlay={activeRow ? (
        activeRow.kind === 'separator'
          ? <SeparatorRow row={activeRow} onDragOver={() => undefined} onDrop={() => undefined} overlay />
          : <PlaylistItemRow row={activeRow} onDragOver={() => undefined} onDrop={() => undefined} overlay />
      ) : null}
    >
      {/* Padding the drop surface keeps the gutters droppable while insetting
          the virtualized stack, whose rows are absolutely positioned. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The focusable playlist region owns its shortcuts and drop target. */}
      <div
        role="region" aria-label="Playlist items" data-shortcut-panel="playlist" tabIndex={-1}
        ref={panelRef} onFocus={onFocus} onBlur={onBlur}
        data-shortcut-selection={JSON.stringify([currentPlaylistEntryId, ...selection.selectedIds])}
        data-testid="playlist-row-drop-surface"
        data-file-shortcuts="allow"
        className="h-full min-h-0 w-full p-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
        onKeyDown={handlePlaylistKeys}
        onDragOver={handleContainerDragOver}
        onDrop={handleDrop}
        onDragLeave={handleDragLeave}
      >
        <VirtualizedList
          getScrollElement={getScrollElement}
          estimateSize={PLAYLIST_ROW_ESTIMATE}
          retainedIndexes={activeRowIndex === -1 ? [] : [activeRowIndex]}
          itemGap={2}
          scrollToIndexRef={virtualScrollToIndexRef}
        >
          {rows.map((row, index) => (
            <PlaylistRowSlot
              key={row.id}
              row={row}
              selectionProps={{
                isMultiSelected: selection.selectedIds.has(row.id),
                actionRows: getActionRows(row.id),
                onSelectionClick: (id, event) => {
                  selection.select(id, event);
                  return Boolean(event.shiftKey || event.metaKey || event.ctrlKey);
                },
                onRemoveRows: handleRemoveRows,
                onMoveRows: handleMoveRows,
              }}
              index={index}
              dropIndex={dropIndex}
              isLast={index === rows.length - 1}
              onDragOver={handleRowDragOver}
              onDrop={handleDrop}
            />
          ))}
        </VirtualizedList>
      </div>
    </SortableList.Root>
  );
}

function PlaylistRowSlot({
  row,
  index,
  dropIndex,
  isLast,
  onDragOver,
  onDrop,
  selectionProps,
}: {
  row: PlaylistRow;
  index: number;
  dropIndex: number | null;
  isLast: boolean;
  onDragOver: (index: number, event: React.DragEvent<HTMLElement>) => void;
  onDrop: (event: React.DragEvent<HTMLElement>) => void;
  selectionProps: PlaylistRowSelectionProps;
}) {
  return (
    <>
      {dropIndex === index && <DropIndicator />}
      {row.kind === 'separator' ? (
        <SeparatorRow
          row={row}
          {...selectionProps}
          onDragOver={(event) => onDragOver(index, event)}
          onDrop={onDrop}
        />
      ) : (
        <PlaylistItemRow
          row={row}
          {...selectionProps}
          onDragOver={(event) => onDragOver(index, event)}
          onDrop={onDrop}
        />
      )}
      {isLast && dropIndex === index + 1 && <DropIndicator />}
    </>
  );
}
