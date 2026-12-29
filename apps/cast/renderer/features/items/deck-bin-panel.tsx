import { useCallback, useMemo, useState, type FocusEvent, type KeyboardEvent } from 'react';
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
import { useNavigationActions } from '../../contexts/navigation-context';
import { itemRefKey } from '../../contexts/use-project-content';
import { itemRefsEqual } from '../../utils/navigation-context-utils';
import { useMultiSelection, useMultiSelectionKeyHandler } from '@lumacast/selection';
import { useCreateItem } from './create-item';
import { CreateItemDropZone } from './create-item-drop-zone';
import { ItemBinRow } from './item-bin-row-body';
import { ItemBinTile } from './item-bin-tile-body';
import type { ItemLike } from './item-bin-types';
import { useDeckBin } from './use-deck-bin';
import { useStableActions } from '../../contexts/use-stable-actions';
import { readableError, wasErrorShown } from '@renderer/runtime/readable-error';

export { useDuplicateItem } from './use-duplicate-item';

const NO_SLIDES: Slide[] = [];
const getItemKey = (item: ItemLike) => item.id;

const itemRefs = new WeakMap<ItemLike, ItemRef>();

/** The same row gives the same reference in every listing, so a search renders only the tiles it adds. */
function itemRefOf(type: ItemRef['type'], item: ItemLike): ItemRef {
  const known = itemRefs.get(item);
  if (known) return known;
  const itemRef = { type, id: item.id } as ItemRef;
  itemRefs.set(item, itemRef);
  return itemRef;
}

export function DeckBinPanel() {
  const { open: openCreateItem } = useCreateItem();
  const { deleteItem, moveItem } = useNavigationActions();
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
  // Kept until the listing changes: a tile renders again only when something it is given is another object.
  const { orderedItemRefs, orderedItemIds, itemRefByKey, virtualSections } = useMemo(() => {
    const refs = sections.flatMap((section) => section.items.map((item) => itemRefOf(section.type, item)));
    return {
      orderedItemRefs: refs,
      orderedItemIds: refs.map(itemRefKey),
      itemRefByKey: new Map(refs.map((itemRef) => [itemRefKey(itemRef), itemRef])),
      virtualSections: sections.map<GroupedVirtualizedCollectionSection<(typeof sections)[number]['items'][number]>>((section) => ({
        key: section.type,
        label: section.label,
        items: section.items,
      })),
    };
  }, [sections]);
  const selection = useMultiSelection(orderedItemIds, 'deck-bin');
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selection.selectedIds.size,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
  });

  // What an action on any selected item applies to. An item outside the selection acts on itself.
  const selectedItemRefs = useMemo(
    () => orderedItemRefs.filter((itemRef) => selection.selectedIds.has(itemRefKey(itemRef))),
    [orderedItemRefs, selection.selectedIds],
  );

  // The focused row owns shortcuts. If it is part of a multi-selection,
  // actions use that selection in visible order.
  const focusedItem = focusedKey ? itemRefByKey.get(focusedKey) : undefined;
  const shortcutTargets = focusedKey === undefined ? null : focusedItem ? (selection.selectedIds.has(itemRefKey(focusedItem)) ? selectedItemRefs : [focusedItem]) : [];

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
  const tileActions = useStableActions({
    onDeleteItems: handleDeleteItems,
    onMoveItems: handleMoveItems,
    onOpen: handleOpen,
    onRename: handleRename,
    onMove: handleMove,
  });
  const renderItem = (viewMode: 'grid' | 'list') => (item: ItemLike, index: number, section: GroupedVirtualizedCollectionSection<ItemLike>) => {
    const key = itemRefKey({ type: section.key as ItemRef['type'], id: item.id });
    const itemRef = itemRefByKey.get(key);
    if (!itemRef) return null;
    const isMultiSelected = selection.selectedIds.has(key);
    const Item = viewMode === 'list' ? ItemBinRow : ItemBinTile;
    return (
      <Item
        key={item.id}
        {...tileActions}
        item={item}
        itemRef={itemRef}
        slides={slidesByItem.get(key) ?? NO_SLIDES}
        isMultiSelected={isMultiSelected}
        actionItemRefs={isMultiSelected ? selectedItemRefs : undefined}
        isSelected={isDetachedDeckBrowser && itemRefsEqual(currentDrawerItemRef, itemRef)}
        onRenameStarted={renameStarted}
        isEditing={itemRefsEqual(renameRequest, itemRef)}
        isFirst={index === 0}
        isLast={index === section.items.length - 1}
      />
    );
  };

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
          getItemKey={getItemKey}
          renderListItem={renderItem('list')}
          renderGridItem={renderItem('grid')}
        />
      </BinShell.Content>
    </BinShell>
  );
}
