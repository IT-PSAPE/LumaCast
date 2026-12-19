import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { hasPrimaryModifier, menuCommandClaimRegistry, setWorkspaceMenu, type WorkspaceMenuOwner } from '@lumacast/commands';
import { useElements } from '@renderer/contexts/canvas/canvas-context';
import type { DraftHistory } from '@renderer/contexts/asset-editor/asset-editor-types';
import { castApi } from '@renderer/runtime/cast-gateway';
import { isEditorListDragging } from './editor-list-navigation';

function historyFocus(target: Element | null): 'canvas' | 'text' | 'draft' | 'save-field' {
  if (isEditorSaveField(target)) return 'save-field';
  if (target?.closest('input, textarea, select, [contenteditable]')) return 'text';
  return target?.closest('[data-shortcut-panel="canvas"]') ? 'canvas' : 'draft';
}

function isEditorSaveField(target: Element | null): target is HTMLElement {
  return target instanceof HTMLElement && (
    (target.matches('input[aria-label="Name"]') && !!target.closest('[data-ui-region="inspector-panel"]'))
    || target.matches('textarea[aria-label="Slide notes"]')
  );
}

/** Save the active editor draft and publish its focused undo owner to the native menu. */
export function useEditorSaveShortcut(owner: WorkspaceMenuOwner, save: () => Promise<void>, hasPendingChanges: boolean, isPushingChanges: boolean, draftHistory: Omit<DraftHistory, 'withHistoryBatch'>) {
  const { canUndo: canUndoElement, canRedo: canRedoElement, undo, redo, undoLabel, redoLabel } = useElements();
  const { canUndo, canRedo, undoDraft, redoDraft } = draftHistory;
  const [focus, setFocus] = useState(() => historyFocus(document.activeElement));
  const saveRef = useRef(save);
  const pushingRef = useRef(isPushingChanges);
  const pendingSaveRef = useRef<number | null>(null);
  const unregisterMenuRef = useRef<(() => void) | null>(null);
  saveRef.current = save;
  pushingRef.current = isPushingChanges;
  const platform = castApi.platform === 'darwin' ? 'darwin' : 'other';
  const requestSave = useCallback((target: Element | null) => {
    if (isEditorSaveField(target)) {
      // Name and notes fields commit on blur. Save after React publishes that draft.
      target.blur();
      if (pendingSaveRef.current !== null) return;
      pendingSaveRef.current = window.setTimeout(() => {
        pendingSaveRef.current = null;
        if (!pushingRef.current) void saveRef.current().catch(() => undefined);
      }, 0);
    } else if (!pushingRef.current) void saveRef.current().catch(() => undefined);
  }, []);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => setFocus(historyFocus(event.target instanceof Element ? event.target : null));
    const onFocusOut = (event: FocusEvent) => setFocus(historyFocus(event.relatedTarget instanceof Element ? event.relatedTarget : null));
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  useLayoutEffect(() => {
    const elementOwner = focus === 'canvas';
    const textOwner = focus === 'text' || focus === 'save-field';
    unregisterMenuRef.current = setWorkspaceMenu(owner, {
      ownsHistory: textOwner || isPushingChanges || hasPendingChanges || canUndo || canRedo || canUndoElement || canRedoElement,
      undoLabel: textOwner ? null : elementOwner ? (canUndoElement ? undoLabel : null) : canUndo ? 'Undo draft change' : null,
      redoLabel: textOwner ? null : elementOwner ? (canRedoElement ? redoLabel : null) : canRedo ? 'Redo draft change' : null,
      actions: {
        'file.save': !isPushingChanges && (hasPendingChanges || focus === 'save-field')
          ? () => requestSave(document.activeElement) : undefined,
        'edit.undo': textOwner ? undefined : elementOwner ? (canUndoElement ? undo : undefined) : canUndo ? undoDraft : undefined,
        'edit.redo': textOwner ? undefined : elementOwner ? (canRedoElement ? redo : undefined) : canRedo ? redoDraft : undefined,
      },
    });
  }, [owner, hasPendingChanges, isPushingChanges, focus, canUndoElement, canRedoElement, undo, redo, undoLabel, redoLabel, canUndo, canRedo, undoDraft, redoDraft, requestSave]);
  useLayoutEffect(() => () => { unregisterMenuRef.current?.(); }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.key === 'Dead'
        || event.getModifierState?.('AltGraph') || event.key.toLowerCase() !== 's'
        || event.shiftKey || event.altKey || !hasPrimaryModifier(event, platform)) return;
      if (isEditorListDragging()) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('[contenteditable], [data-shortcuts-scope="ignore"], [role="dialog"], [role="menu"]')) return;
      if (!isEditorSaveField(target instanceof Element ? target : null) && target instanceof HTMLElement && target.closest('input, textarea, select')) return;
      event.preventDefault();
      menuCommandClaimRegistry.claim('file.save');
      requestSave(target instanceof Element ? target : null);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [platform, requestSave]);
  useEffect(() => () => {
    if (pendingSaveRef.current !== null) window.clearTimeout(pendingSaveRef.current);
  }, []);
}
