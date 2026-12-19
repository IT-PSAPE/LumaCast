import { useCallback, useMemo, useRef } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';
import { EmptyState } from '@lumacast/ui';
import { SortableList, useSortableOrder, type SortableOrderCommit } from '@renderer/components/layout/sortable-list';
import { useElements } from '@renderer/contexts/canvas/canvas-context';
import { SortableLayerRow } from './sortable-layer-row';
import { isEditorListDragging } from './editor-list-navigation';
import type { SelectionModifiers } from '@lumacast/selection';
import { hasPrimaryModifier, menuCommandClaimRegistry, menuCommandForEvent } from '@lumacast/commands';
import { castApi } from '@renderer/runtime/cast-gateway';

const elementId = (element: SlideElement) => element.id;

export function ElementLayersPanel({ emptyMessage }: { emptyMessage: string }) {
  const { effectiveElements, selectedElementIds, selectElement, selectElements, clearSelection, reorderElements, renameElement, toggleElementVisibility, toggleElementLock } = useElements();
  const anchorRef = useRef<Id | null>(null);
  const selectedIds = useMemo(() => new Set(selectedElementIds), [selectedElementIds]);
  const platform = castApi.platform === 'darwin' ? 'darwin' : 'other';

  // Top of the list is front-most (highest layer, then highest zIndex), so the
  // panel order is the reverse of the paint order `reorderElements` takes.
  const frontToBack = effectiveElements.slice().reverse();

  const commitReorder = useCallback(
    // Not guarded with .catch here (unlike the one-shot element ops): a
    // reorderElements rejection — #214, an element deleted mid-drag — is what
    // tells useSortableOrder to put the row back.
    ({ orderedIds }: SortableOrderCommit) => reorderElements(orderedIds.slice().reverse()),
    [reorderElements],
  );

  const { items: orderedElements, dnd } = useSortableOrder({
    items: frontToBack,
    getId: elementId,
    commit: commitReorder,
    selectedIds,
  });

  function handleSelect(element: SlideElement, modifiers: SelectionModifiers) {
    const ids = orderedElements.map((item) => item.id);
    const toggle = modifiers.metaKey || modifiers.ctrlKey;
    if (modifiers.shiftKey) {
      const anchorId = anchorRef.current && ids.includes(anchorRef.current) ? anchorRef.current : selectedElementIds[0] ?? element.id;
      const anchorIndex = ids.indexOf(anchorId);
      const index = ids.indexOf(element.id);
      const range = ids.slice(Math.min(anchorIndex, index), Math.max(anchorIndex, index) + 1);
      selectElements(toggle ? Array.from(new Set([...selectedElementIds, ...range])) : range);
      anchorRef.current = anchorId;
    } else if (toggle) {
      selectElements(selectedIds.has(element.id) ? selectedElementIds.filter((id) => id !== element.id) : [...selectedElementIds, element.id]);
      anchorRef.current = element.id;
    } else {
      selectElement(element.id);
      anchorRef.current = element.id;
    }
  }

  function handleLayerShortcut(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.key === 'Dead'
      || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.closest('button, input, textarea, select, [contenteditable]')) return;
    const rowId = target.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId;
    if (!rowId) return;
    const row = orderedElements.find((element) => element.id === rowId);
    if (!row) return;
    const targets = selectedIds.has(row.id) ? orderedElements.filter((element) => selectedIds.has(element.id)) : [row];
    const key = event.key.toLowerCase();
    if (!event.shiftKey && (key === 'l' || key === 'h')) {
      event.preventDefault();
      event.stopPropagation();
      if (key === 'l') void Promise.resolve(toggleElementLock(row.id, row.payload.locked !== true)).catch(() => undefined);
      else void Promise.resolve(toggleElementVisibility(row.id, row.payload.visible === false)).catch(() => undefined);
      return;
    }
    const backwards = event.key === '[' || event.key === '{';
    const forwards = event.key === ']' || event.key === '}';
    if (!backwards && !forwards) return;
    event.preventDefault();
    event.stopPropagation();
    const movable = new Set(targets.filter((element) => element.payload.locked !== true).map((element) => element.id));
    if (movable.size === 0) return;
    const ids = effectiveElements.map((element) => element.id);
    const next = ids.slice();
    if (event.shiftKey) {
      const moving = next.filter((id) => movable.has(id));
      const resting = next.filter((id) => !movable.has(id));
      next.splice(0, next.length, ...(backwards ? [...moving, ...resting] : [...resting, ...moving]));
    } else if (backwards) {
      for (let index = 1; index < next.length; index += 1) {
        if (movable.has(next[index]) && !movable.has(next[index - 1])) [next[index], next[index - 1]] = [next[index - 1], next[index]];
      }
    } else {
      for (let index = next.length - 2; index >= 0; index -= 1) {
        if (movable.has(next[index]) && !movable.has(next[index + 1])) [next[index], next[index + 1]] = [next[index + 1], next[index]];
      }
    }
    if (next.some((id, index) => id !== ids[index])) void reorderElements(next).catch(() => undefined);
  }

  if (orderedElements.length === 0) {
    return (
      <EmptyState.Root fill data-ui-region="object-list-panel" data-shortcut-panel="layers" tabIndex={-1} aria-label="Layers">
        <EmptyState.Title>{emptyMessage}</EmptyState.Title>
      </EmptyState.Root>
    );
  }

  // Focused layer rows delegate their shortcuts to the containing panel.
  /* eslint-disable jsx-a11y/no-noninteractive-element-interactions */
  return (
    <SortableList.Root {...dnd}>
      <div
        // Key delegation only (select all, clear); the rows are the controls.
        role="group"
        data-ui-region="object-list-panel"
        data-shortcut-panel="layers"
        tabIndex={-1}
        aria-label="Layers"
        className="flex w-full flex-col gap-1.5"
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.key === 'Dead'
            || event.nativeEvent.getModifierState?.('AltGraph') || isEditorListDragging()) return;
          handleLayerShortcut(event);
          if (event.defaultPrevented) return;
          const target = event.target;
          if (!(target instanceof HTMLElement) || target.closest('button, input, textarea, select, [contenteditable], [role="menuitem"], [data-shortcuts-scope="ignore"]')) return;
          if (hasPrimaryModifier(event, platform) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'a') {
            event.preventDefault();
            event.stopPropagation();
            const command = menuCommandForEvent(event.nativeEvent, platform, 'item-editor');
            if (command) menuCommandClaimRegistry.claim(command);
            selectElements(orderedElements.map((element) => element.id));
          } else if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            clearSelection();
            anchorRef.current = null;
          }
        }}
      >
        {orderedElements.map((element) => (
          <SortableLayerRow
            key={element.id}
            element={element}
            isSelected={selectedIds.has(element.id)}
            onSelect={handleSelect}
            onRename={renameElement}
            onToggleVisibility={toggleElementVisibility}
            onToggleLock={toggleElementLock}
          />
        ))}
      </div>
    </SortableList.Root>
  );
}
/* eslint-enable jsx-a11y/no-noninteractive-element-interactions */
