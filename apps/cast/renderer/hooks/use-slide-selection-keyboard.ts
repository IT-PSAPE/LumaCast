import { useCallback, type KeyboardEvent } from 'react';
import { hasPrimaryModifier, menuCommandClaimRegistry, menuCommandForEvent } from '@lumacast/commands';
import { castApi } from '../runtime/cast-gateway';

interface SlideSelectionKeyboardOptions {
  selectAll: () => void;
  clearSelection: () => void;
  duplicateSelected: () => Promise<void>;
  deleteSelected: () => Promise<void>;
}

/** Keep slide collection shortcuts local to the focused slide list or grid. */
export function useSlideSelectionKeyboard({ selectAll, clearSelection, duplicateSelected, deleteSelected }: SlideSelectionKeyboardOptions) {
  const platform = castApi.platform === 'darwin' ? 'darwin' : 'other';
  return useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.getModifierState?.('AltGraph')) return;
    const target = event.target;
    if (target instanceof HTMLElement && (
      target.isContentEditable
      || target.closest('input, textarea, select, [contenteditable="true"]')
      // Let dnd-kit's document listener restore the pre-drag order.
      || (event.key === 'Escape' && (
        event.currentTarget.ownerDocument.querySelector('[data-sortable-dragging]')
        || event.currentTarget.querySelector('[aria-roledescription="sortable"][aria-pressed="true"]')
      ))
    )) return;

    const hasModifier = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const command = !event.altKey && !event.shiftKey && hasPrimaryModifier(event, platform);
    const handled = command && key === 'a'
      ? selectAll
      : command && key === 'd'
        ? () => { void duplicateSelected().catch(() => undefined); }
        : !hasModifier && !event.altKey && !event.shiftKey && (event.key === 'Delete' || event.key === 'Backspace')
          ? () => { void deleteSelected().catch(() => undefined); }
          : !hasModifier && !event.altKey && !event.shiftKey && event.key === 'Escape'
            ? clearSelection
            : null;
    if (!handled) return;

    event.preventDefault();
    event.stopPropagation();
    const menuCommand = menuCommandForEvent(event.nativeEvent, platform);
    if (menuCommand) menuCommandClaimRegistry.claim(menuCommand);
    handled();
  }, [clearSelection, deleteSelected, duplicateSelected, selectAll, platform]);
}
