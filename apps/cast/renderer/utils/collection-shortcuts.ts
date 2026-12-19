import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { hasPrimaryModifier, menuCommandClaimRegistry } from '@lumacast/commands';
import { castApi } from '../runtime/cast-gateway';

export type CollectionShortcut = 'rename' | 'toggle' | 'duplicate' | 'search' | 'import' | 'previous' | 'next' | 'delete';

/** Match one key with exactly the modifiers assigned to the current platform. */
export function collectionShortcut(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'getModifierState'>,
  platform: 'darwin' | 'other',
): CollectionShortcut | null {
  if (event.isComposing || event.key === 'Dead' || event.getModifierState?.('AltGraph') || event.altKey) return null;
  const primary = hasPrimaryModifier(event, platform);
  if (event.metaKey || event.ctrlKey) {
    if (!primary || event.shiftKey) return null;
    switch (event.key.toLowerCase()) {
      case 'd': return 'duplicate';
      case 'f': return 'search';
      case 'i': return 'import';
      default: return null;
    }
  }
  if (event.shiftKey) return event.key === ' ' ? 'toggle' : null;
  switch (event.key) {
    case 'F2': return 'rename';
    case 'Delete':
    case 'Backspace': return 'delete';
    case 'PageUp': return 'previous';
    case 'PageDown': return 'next';
    default: return null;
  }
}

export function getCollectionShortcut(event: ReactKeyboardEvent<HTMLElement>): CollectionShortcut | null {
  return collectionShortcut(event.nativeEvent, castApi.platform === 'darwin' ? 'darwin' : 'other');
}

export function allowCollectionSelectionShortcut(event: ReactKeyboardEvent<HTMLElement>): boolean {
  if (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.getModifierState?.('AltGraph')) return false;
  if (event.key.toLowerCase() !== 'a') return true;
  return hasPrimaryModifier(event, castApi.platform === 'darwin' ? 'darwin' : 'other')
    && !event.shiftKey && !event.altKey;
}

export function isCollectionContextMenuShortcut(event: ReactKeyboardEvent<HTMLElement>): boolean {
  if (event.repeat || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
  return (event.key === 'ContextMenu' && !event.shiftKey) || (event.key === 'F10' && event.shiftKey);
}

export function consumeCollectionShortcut(event: ReactKeyboardEvent<HTMLElement>, shortcut: CollectionShortcut): void {
  event.preventDefault();
  event.stopPropagation();
  if (shortcut === 'duplicate') menuCommandClaimRegistry.claim('edit.duplicate');
}

export function adjacentCollectionIndex<T>(
  items: readonly T[],
  currentIndex: number,
  direction: 'previous' | 'next',
  isBrowsable: (item: T) => boolean = () => true,
): number | null {
  const step = direction === 'next' ? 1 : -1;
  const start = currentIndex < 0 ? (step > 0 ? -1 : items.length) : currentIndex;
  for (let index = start + step; index >= 0 && index < items.length; index += step) {
    if (isBrowsable(items[index])) return index;
  }
  return null;
}

/** Apply item shortcuts only on the row itself, leaving nested controls alone. */
export function handleCollectionItemShortcut(
  event: ReactKeyboardEvent<HTMLElement>,
  actions: { onToggle?: () => void; onRename?: () => void; onDuplicate?: () => void },
): boolean {
  if (event.defaultPrevented || event.target !== event.currentTarget) return false;
  const shortcut = getCollectionShortcut(event);
  const action = shortcut === 'toggle' ? actions.onToggle
    : shortcut === 'rename' ? actions.onRename
    : shortcut === 'duplicate' ? actions.onDuplicate
    : undefined;
  if (shortcut !== 'toggle' && shortcut !== 'rename' && shortcut !== 'duplicate') return false;
  consumeCollectionShortcut(event, shortcut);
  if (!event.repeat) action?.();
  return true;
}
