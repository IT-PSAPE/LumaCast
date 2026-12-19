import { useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { useFocusedMenuActions } from './focused-menu-actions';
import { consumeCollectionShortcut, getCollectionShortcut } from './collection-shortcuts';

interface CollectionPanelOptions {
  visibleIds: readonly string[];
  selectedIds: ReadonlySet<string>;
  currentId?: string | null;
  canRename?: boolean;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onToggle?: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onDelete?: (id: string) => void | Promise<void>;
}

/** Connect the panel's keyboard and native menu commands to its visible items. */
export function useCollectionPanelShortcuts(options: CollectionPanelOptions) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string | null | undefined>(undefined);
  const { visibleIds, selectedIds, currentId, canRename, onSelectAll, onClearSelection, onToggle, onDuplicate, onDelete } = options;
  const selected = [...selectedIds].filter((id) => visibleIds.includes(id));
  const fallback = selected[0] ?? (currentId && visibleIds.includes(currentId) ? currentId : null);
  const target = focus === undefined ? null : focus === null ? fallback : visibleIds.includes(focus) ? focus : null;

  useFocusedMenuActions(panelRef, {
    'edit.selectAll': focus !== undefined && visibleIds.length ? onSelectAll : undefined,
    'edit.clearSelection': focus !== undefined && selected.length ? onClearSelection : undefined,
    'edit.duplicate': target && onDuplicate ? () => onDuplicate(target) : undefined,
    'edit.delete': target && onDelete && (focus !== null || selected.length) ? () => onDelete(target) : undefined,
  });

  function onFocus(event: FocusEvent<HTMLDivElement>) {
    const element = event.target;
    if (!(element instanceof HTMLElement) || element.closest('input, textarea, select, button, [contenteditable="true"]')) {
      setFocus(undefined);
      return;
    }
    const item = element.closest<HTMLElement>('[data-shortcut-id]');
    setFocus(item && panelRef.current?.contains(item) ? item.dataset.shortcutId ?? null : element === panelRef.current ? null : undefined);
  }

  function onBlur(event: FocusEvent<HTMLDivElement>) {
    if (!(event.relatedTarget instanceof Node) || !panelRef.current?.contains(event.relatedTarget)) setFocus(undefined);
  }

  function handlePanelShortcut(event: KeyboardEvent<HTMLDivElement>): boolean {
    if (event.defaultPrevented || event.target !== event.currentTarget) return false;
    const shortcut = getCollectionShortcut(event);
    if (shortcut !== 'rename' && shortcut !== 'duplicate'
      && !(shortcut === 'toggle' && onToggle && selected.length <= 1)
      && !(shortcut === 'delete' && onDelete && selected.length)) return false;
    consumeCollectionShortcut(event, shortcut);
    if (event.repeat || !fallback) return true;
    if (shortcut === 'duplicate') onDuplicate?.(fallback);
    else if (shortcut === 'toggle') onToggle?.(fallback);
    else if (shortcut === 'delete') void Promise.resolve(onDelete?.(fallback)).catch(() => undefined);
    else if (canRename && selected.length <= 1) {
      // Move focus to the row and reuse its rename handler.
      const row = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-shortcut-id]')]
        .find((item) => item.dataset.shortcutId === fallback);
      row?.focus({ preventScroll: true });
      row?.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true }));
    }
    return true;
  }

  return { panelRef, onFocus, onBlur, handlePanelShortcut };
}
