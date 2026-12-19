import type { KeyboardEvent } from 'react';
import type { Id } from '@lumacast/kernel';

export function isEditorListDragging(): boolean {
  return !!document.querySelector('[data-sortable-dragging], [aria-roledescription="sortable"][aria-pressed="true"]');
}

/** Navigate within the focused list, including when both theme families are visible. */
export function handleEditorListNavigation(
  event: KeyboardEvent<HTMLElement>,
  items: readonly { id: Id }[],
  currentId: Id | null,
  select: (id: Id, index: number) => void,
): boolean {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.getModifierState?.('AltGraph')
    || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !items.length) return false;
  const { target, currentTarget: panel } = event;
  if (!(target instanceof HTMLElement) || (target !== panel && !target.hasAttribute('data-shortcut-id'))
    || target.closest('[data-shortcut-panel]') !== panel
    || target.closest('[data-shortcuts-scope="ignore"], [contenteditable], [role="dialog"], [role="menu"]')) return false;

  const focusedId = target.dataset.shortcutId ?? currentId;
  const index = items.findIndex((item) => item.id === focusedId);
  const next = index < 0 ? 0 : index + (event.key === 'ArrowDown' ? 1 : -1);
  if (next < 0 || next >= items.length) return false;

  event.preventDefault();
  event.stopPropagation();
  const id = items[next].id;
  select(id, next);
  const row = [...panel.querySelectorAll<HTMLElement>('[data-shortcut-id]')].find((item) => item.dataset.shortcutId === id);
  // An off-screen virtualized slide may not have a mounted thumbnail yet.
  (row ?? panel).focus({ preventScroll: true });
  return true;
}
