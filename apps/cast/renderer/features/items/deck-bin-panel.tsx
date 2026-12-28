import { useCallback, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { useCast } from '../../contexts/app-context';
import { createHistoryBatchId } from '../../contexts/app-store';
import { castApi } from '@renderer/runtime/cast-gateway';
import { runDeckItemShortcut, useDeckShortcutBindings } from './deck-shortcuts';
import { openExportDialog } from './export-dialog';
import type { ItemRef, Slide } from '@lumacast/composition';
import { useConfirm } from '@lumacast/ui';
import { BinShell } from '@renderer/components/layout/bin-shell';
import { useBinControls } from '@renderer/components/controls/bin-controls';
import { GroupedVirtualizedCollection, type GroupedVirtualizedCollectionSection } from '@renderer/components/layout/virtualized-grouped-collection';
import { useNavigation } from '../../contexts/navigation-context';
import { itemRefKey } from '../../contexts/use-project-content';
import { useMultiSelection, useMultiSelectionKeyHandler } from '@lumacast/selection';
import { useCreateItem } from './create-item';
import { CreateItemDropZone } from './create-item-drop-zone';
import { ItemBinRow } from './item-bin-row-body';
import { ItemBinTile } from './item-bin-tile-body';
import type { ItemLike } from './item-bin-types';
import { useDeckBin } from './use-deck-bin';
import { readableError, wasErrorShown } from '@renderer/runtime/readable-error';

export { useDuplicateItem } from './use-duplicate-item';

export function DeckBinPanel() {
  const { open: openCreateItem } = useCreateItem();
  const { deleteItem, moveItem } = useNavigation();
  const { mutatePatch, setStatusText } = useCast();
  const [focusedKey, setFocusedKey] = useState<string | null | undefined>(undefined);
  const [renameRequest, setRenameRequest] = useState<ItemRef | null>(null);
  const renameStarted = useCallback(() => setRenameRequest(null), []);
  const confirm = useConfirm();
  const {
    sections,
    browseItem,
    isDetachedDeckBrowser,
    currentDrawerItemRef,
    handleRename,
    handleMove,
    slidesByItem,
  } = useDeckBin();
  const { state: { viewMode, grid } } = useBinControls();
  const gridSize = grid?.value ?? 6;
  const orderedItemRefs = sections.flatMap((section) => section.items.map((item) => ({ type: section.type, id: item.id } as ItemRef)));
  const orderedItemIds = orderedItemRefs.map(itemRefKey);
  const itemRefByKey = new Map(orderedItemRefs.map((itemRef) => [itemRefKey(itemRef), itemRef]));
  const selection = useMultiSelection(orderedItemIds, 'deck-bin');
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selection.selectedIds.size,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
  });

  function getActionItemRefs(clickedItemRef: ItemRef): ItemRef[] {
    return selection.actionIds(itemRefKey(clickedItemRef)).flatMap((id) => {
      const itemRef = itemRefByKey.get(id);
      return itemRef ? [itemRef] : [];
    });
  }

  // The focused row owns shortcuts. If it is part of a multi-selection,
  // actions use that selection in visible order.
  const focusedItem = focusedKey ? itemRefByKey.get(focusedKey) : undefined;
  const shortcutTargets = focusedKey === undefined ? null : focusedItem ? getActionItemRefs(focusedItem) : [];

  async function duplicateItems(itemRefs: readonly ItemRef[]) {
    const batchId = createHistoryBatchId();
    let lastCopy: ItemRef | null = null;
    let completed = 0;
    try {
      for (const itemRef of itemRefs) {
        await mutatePatch(async () => {
          const result = await castApi.duplicateItem(itemRef);
          lastCopy = { type: itemRef.type, id: result.itemId };
          return result.patch;
        }, { batchId, action: 'Duplicate' });
        completed += 1;
      }
      setStatusText(`Duplicated ${completed} ${completed === 1 ? 'item' : 'items'}`);
    } catch (error) {
      const reason = wasErrorShown(error) ? '' : `: ${readableError(error)}`;
      setStatusText(`Duplicated ${completed} of ${itemRefs.length} items${reason}`);
    }
    if (lastCopy) browseItem(lastCopy);
  }

  useDeckShortcutBindings(shortcutTargets, (shortcut, refs) => {
    if (refs.length === 0) return false;
    if (shortcut === 'rename') {
      if (refs.length !== 1) return false;
      setRenameRequest(refs[0]);
    } else if (shortcut === 'export') {
      openExportDialog(refs);
    } else {
      void duplicateItems(refs);
    }
    return true;
  });

  function updateFocusedRow(target: EventTarget | null) {
    const element = target instanceof HTMLElement && target.matches('[data-deck-item-key]') ? target : null;
    setFocusedKey(element?.dataset.deckItemKey ?? null);
  }

  function handleDeckKeys(event: KeyboardEvent<HTMLElement>) {
    const element = event.target instanceof HTMLElement ? event.target : null;
    if (event.defaultPrevented || event.nativeEvent.isComposing || !element?.matches('[data-deck-item-key]')
      || element.closest('input, textarea, select, [contenteditable="true"]')) {
      handleSelectionKeys(event);
      return;
    }
    const mod = castApi.platform === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const shortcut = !event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey && event.key === 'F2'
      ? 'rename'
      : mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'd' ? 'duplicate' : null;
    if (shortcut) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) runDeckItemShortcut(shortcut);
      return;
    }
    handleSelectionKeys(event);
  }

  function handleFocus(event: FocusEvent<HTMLElement>) {
    updateFocusedRow(event.target);
  }

  function handleBlur(event: FocusEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusedKey(undefined);
  }

  function retainSelection(itemRefs: readonly ItemRef[]) {
    const visible = [...itemRefs].sort((left, right) => orderedItemIds.indexOf(itemRefKey(left)) - orderedItemIds.indexOf(itemRefKey(right)));
    selection.clearSelection();
    visible.forEach((itemRef, index) => selection.select(itemRefKey(itemRef), index === 0 ? {} : { ctrlKey: true }));
  }

  async function handleDeleteItems(itemRefs: readonly ItemRef[]) {
    const ok = await confirm({
      title: `Delete ${itemRefs.length} items?`,
      description: 'These items and all their slides will be permanently removed. This action cannot be undone.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;

    for (let index = 0; index < itemRefs.length; index += 1) {
      try {
        await deleteItem(itemRefs[index]);
      } catch {
        retainSelection(itemRefs.slice(index));
        return;
      }
    }
    selection.clearSelection();
  }

  async function handleMoveItems(itemRefs: readonly ItemRef[], direction: 'up' | 'down') {
    const sectionOrder = new Map(sections.map((section, index) => [section.type, index]));
    const visibleOrder = new Map(orderedItemRefs.map((itemRef, index) => [itemRefKey(itemRef), index]));
    const manualOrder = new Map(sections.flatMap((section) => section.items.map((item, index) => [
      itemRefKey({ type: section.type, id: item.id }),
      typeof item.order === 'number' ? item.order : index,
    ] as const)));
    const ordered = [...itemRefs].sort((left, right) => {
      const sectionDelta = (sectionOrder.get(left.type) ?? 0) - (sectionOrder.get(right.type) ?? 0);
      if (sectionDelta !== 0) return sectionDelta;
      const leftOrder = manualOrder.get(itemRefKey(left)) ?? visibleOrder.get(itemRefKey(left)) ?? 0;
      const rightOrder = manualOrder.get(itemRefKey(right)) ?? visibleOrder.get(itemRefKey(right)) ?? 0;
      const orderDelta = leftOrder - rightOrder;
      return direction === 'up' ? orderDelta : -orderDelta;
    });
    for (let index = 0; index < ordered.length; index += 1) {
      try {
        await moveItem(ordered[index], direction);
      } catch {
        retainSelection(ordered.slice(index));
        return;
      }
    }
  }

  function handleOpen(itemRef: ItemRef, event?: React.MouseEvent<HTMLElement>) {
    selection.select(itemRefKey(itemRef), event);
    if (event?.shiftKey || event?.metaKey || event?.ctrlKey) return;
    browseItem(itemRef);
  }
  const virtualSections = sections.map<GroupedVirtualizedCollectionSection<(typeof sections)[number]['items'][number]>>((section) => ({
    key: section.type,
    label: section.label,
    items: section.items,
  }));

  return (
    <BinShell>
      <BinShell.Content data-shortcuts-scope="ignore" data-file-shortcuts="allow" onKeyDown={handleDeckKeys} onFocusCapture={handleFocus} onBlurCapture={handleBlur}>
        <GroupedVirtualizedCollection
          sections={virtualSections}
          mode={viewMode}
          gridItemSize={gridSize}
          listItemEstimate={44}
          gridRowEstimate={180}
          emptyEstimate={208}
          renderEmptyState={(section) => (
            <CreateItemDropZone
              itemType={section.key as ItemRef['type']}
              onActivate={() => openCreateItem(section.key as ItemRef['type'])}
            />
          )}
          getItemKey={(item) => item.id}
          renderListItem={(item, index, section) => renderItemBinNode({
            item,
            index,
            section,
            viewMode: 'list',
            isDetachedDeckBrowser,
            currentDrawerItemRef,
            editingItemRef: renameRequest,
            onRenameStarted: renameStarted,
            slidesByItem,
            selectedItemIds: selection.selectedIds,
            getActionItemRefs,
            onDeleteItems: handleDeleteItems,
            onMoveItems: handleMoveItems,
            onOpen: handleOpen,
            onRename: handleRename,
            onMove: handleMove,
          })}
          renderGridItem={(item, index, section) => renderItemBinNode({
            item,
            index,
            section,
            viewMode: 'grid',
            isDetachedDeckBrowser,
            currentDrawerItemRef,
            editingItemRef: renameRequest,
            onRenameStarted: renameStarted,
            slidesByItem,
            selectedItemIds: selection.selectedIds,
            getActionItemRefs,
            onDeleteItems: handleDeleteItems,
            onMoveItems: handleMoveItems,
            onOpen: handleOpen,
            onRename: handleRename,
            onMove: handleMove,
          })}
        />
      </BinShell.Content>
    </BinShell>
  );
}

function renderItemBinNode<T extends ItemLike>({
  item,
  index,
  section,
  viewMode,
  isDetachedDeckBrowser,
  currentDrawerItemRef,
  editingItemRef,
  onRenameStarted,
  slidesByItem,
  selectedItemIds,
  getActionItemRefs,
  onDeleteItems,
  onMoveItems,
  onOpen,
  onRename,
  onMove,
}: {
  item: T;
  index: number;
  section: GroupedVirtualizedCollectionSection<T>;
  viewMode: 'grid' | 'list';
  isDetachedDeckBrowser: boolean;
  currentDrawerItemRef: ItemRef | null;
  editingItemRef: ItemRef | null;
  onRenameStarted: () => void;
  slidesByItem: ReadonlyMap<string, Slide[]>;
  selectedItemIds: ReadonlySet<string>;
  getActionItemRefs: (itemRef: ItemRef) => ItemRef[];
  onDeleteItems: (itemRefs: readonly ItemRef[]) => void | Promise<void>;
  onMoveItems: (itemRefs: readonly ItemRef[], direction: 'up' | 'down') => void | Promise<void>;
  onOpen: (itemRef: ItemRef, event?: React.MouseEvent<HTMLElement>) => void;
  onRename: (itemRef: ItemRef, title: string) => void;
  onMove: (itemRef: ItemRef, direction: 'up' | 'down') => void;
}) {
  const itemRef: ItemRef = { type: section.key as ItemRef['type'], id: item.id };
  const shared = {
    item,
    itemRef,
    slides: slidesByItem.get(itemRefKey(itemRef)) ?? [],
    isMultiSelected: selectedItemIds.has(itemRefKey(itemRef)),
    actionItemRefs: getActionItemRefs(itemRef),
    onDeleteItems,
    onMoveItems,
    isSelected: isDetachedDeckBrowser && currentDrawerItemRef !== null
      && currentDrawerItemRef.type === itemRef.type && currentDrawerItemRef.id === item.id,
    onRenameStarted,
    isEditing: editingItemRef !== null && editingItemRef.type === itemRef.type && editingItemRef.id === item.id,
    isFirst: index === 0,
    isLast: index === section.items.length - 1,
    onOpen,
    onRename,
    onMove,
  };

  return viewMode === 'list'
    ? <ItemBinRow key={item.id} {...shared} />
    : <ItemBinTile key={item.id} {...shared} />;
}
