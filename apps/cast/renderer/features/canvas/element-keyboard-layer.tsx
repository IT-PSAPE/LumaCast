import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { hasPrimaryModifier, menuCommandClaimRegistry, menuCommandForEvent } from '@lumacast/commands';
import { castApi } from '@renderer/runtime/cast-gateway';
import { cn, OverlayStackContext } from '@lumacast/ui';
import { describeElement, describeGeometry, describeSelection } from './element-accessibility';
import { createHistoryBatchId } from '../../contexts/history-batch';

const MIN_SIZE = 16;

interface ElementKeyboardLayerProps {
  elements: SlideElement[];
  selectedIds: readonly Id[];
  isCanvasInteracting?: boolean;
  sceneOffsetX: number;
  sceneOffsetY: number;
  sceneScale: number;
  selectElements: (ids: Id[]) => void;
  clearSelection: () => void;
  nudge: (dx: number, dy: number, historyBatchId?: string) => Promise<void>;
  commitUpdates: (updates: ElementUpdateInput[], withHistory?: boolean, historyBatchId?: string) => Promise<void>;
  deleteSelected: () => Promise<number>;
  beginTextEdit: (id: Id) => void;
}

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * The keyboard and screen-reader surface of the slide canvas. Konva draws to a
 * `<canvas>`, which exposes nothing to assistive technology, so this renders one
 * transparent, focusable `option` per element exactly over its on-canvas bounds.
 *
 * - One tab stop (roving tabindex); Page Up/Down, Home and End move focus, and
 *   selection follows focus so the Konva transformer shows what is focused.
 * - Enter/Space select the focused element; Shift+Space toggles it in a multi-selection.
 * - Arrows nudge the selection by 1px (Shift: 10px); Alt+Arrows resize it by 1px
 *   (Shift: 10px); Delete/Backspace deletes (undoable with Cmd/Ctrl+Z); Escape clears.
 * - A polite live region announces every selection change and move/resize.
 *
 * The overlay never takes pointer events, so mouse editing is unchanged.
 */
export function ElementKeyboardLayer({
  elements, selectedIds, isCanvasInteracting, sceneOffsetX, sceneOffsetY, sceneScale,
  selectElements, clearSelection, nudge, commitUpdates, deleteSelected, beginTextEdit,
}: ElementKeyboardLayerProps) {
  const helpId = useId();
  const overlays = useContext(OverlayStackContext);
  const optionRefs = useRef(new Map<Id, HTMLDivElement>());
  const listboxRef = useRef<HTMLDivElement>(null);
  const pendingDeleteFocus = useRef<{
    focusedId: Id;
    selectedIds: readonly Id[];
    candidates: Id[];
  } | null>(null);
  const [focusedId, setFocusedId] = useState<Id | null>(null);
  const [message, setMessage] = useState('');
  const previousSelection = useRef<string>(selectedIds.join(','));
  const gestureRef = useRef<{ key: string; modifiers: string; selection: string; targetId: Id; id: string; cancelled: boolean } | null>(null);
  const platform = castApi.platform === 'darwin' ? 'darwin' : 'other';

  const selectionKey = selectedIds.join(',');
  useEffect(() => {
    if (gestureRef.current && gestureRef.current.selection !== selectionKey) gestureRef.current.cancelled = true;
  }, [selectionKey]);
  useEffect(() => {
    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      if (gestureRef.current?.key === event.key) gestureRef.current = null;
    };
    const onBlur = () => { gestureRef.current = null; };
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keyup', onKeyUp); window.removeEventListener('blur', onBlur); };
  }, []);
  useEffect(() => {
    if (previousSelection.current === selectionKey) return;
    previousSelection.current = selectionKey;
    setMessage(describeSelection(elements, selectedIds));
  }, [elements, selectedIds, selectionKey]);

  useLayoutEffect(() => {
    const pending = pendingDeleteFocus.current;
    if (!pending || !pending.selectedIds.some((id) => !elements.some((element) => element.id === id))) return;
    pendingDeleteFocus.current = null;
    const active = document.activeElement;
    if (active !== document.body && active !== listboxRef.current && active !== optionRefs.current.get(pending.focusedId)) return;
    const nextId = pending.candidates.find((id) => optionRefs.current.has(id));
    if (nextId) {
      setFocusedId(nextId);
      optionRefs.current.get(nextId)?.focus();
    } else {
      setFocusedId(null);
      listboxRef.current?.focus();
    }
  }, [elements]);

  const tabStopId = (focusedId && elements.some((element) => element.id === focusedId) ? focusedId : null)
    ?? selectedIds.find((id) => elements.some((element) => element.id === id))
    ?? elements[0]?.id
    ?? null;

  const focusElement = useCallback((id: Id) => {
    setFocusedId(id);
    optionRefs.current.get(id)?.focus();
    selectElements([id]);
  }, [selectElements]);

  const resize = useCallback(async (dw: number, dh: number, historyBatchId?: string) => {
    const targets = elements.filter((element) => selectedIds.includes(element.id) && !element.payload.locked && element.payload.visible !== false);
    if (targets.length === 0) return;
    const updates = targets.map((element) => ({
      id: element.id,
      width: Math.max(MIN_SIZE, element.width + dw),
      height: Math.max(MIN_SIZE, element.height + dh),
    }));
    await commitUpdates(updates, true, historyBatchId);
    const first = targets[0];
    const update = updates[0];
    setMessage(describeGeometry({ ...first, width: update.width, height: update.height }));
  }, [commitUpdates, elements, selectedIds]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement> | globalThis.KeyboardEvent, element: SlideElement, index: number) => {
    const native = 'nativeEvent' in event ? event.nativeEvent : event;
    if (event.defaultPrevented || native.isComposing || event.key === 'Dead' || native.getModifierState?.('AltGraph')
      || isCanvasInteracting || overlays?.stack.length || document.querySelector('[data-sortable-dragging]')) return;
    const modifiers = `${event.altKey}:${event.shiftKey}:${event.metaKey}:${event.ctrlKey}`;
    if (gestureRef.current && (gestureRef.current.key !== event.key || gestureRef.current.modifiers !== modifiers)) {
      gestureRef.current.cancelled = true;
    }
    const step = event.shiftKey ? 10 : 1;
    const arrow = ARROWS[event.key];
    const handled = (): void => {
      event.preventDefault();
      event.stopPropagation();
      const command = menuCommandForEvent(native);
      if (command) menuCommandClaimRegistry.claim(command);
    };

    if (arrow && !event.metaKey && !event.ctrlKey) {
      handled();
      const currentGesture = gestureRef.current;
      if (currentGesture && (currentGesture.key !== event.key || currentGesture.modifiers !== modifiers
        || currentGesture.selection !== selectionKey || currentGesture.targetId !== element.id)) currentGesture.cancelled = true;
      if (currentGesture?.cancelled) return;
      // Act on the selection, never on a stale one: if focus is on an element
      // that is not selected (it was deselected or the selection came from a
      // pointer click elsewhere), the first press selects it.
      if (!selectedIds.includes(element.id)) {
        gestureRef.current = { key: event.key, modifiers, selection: selectionKey, targetId: element.id,
          id: createHistoryBatchId(), cancelled: true };
        selectElements([element.id]);
        return;
      }
      const target = elements.find((item) => selectedIds.includes(item.id) && !item.payload.locked && item.payload.visible !== false);
      if (!target) { setMessage(`${describeElement(element)} is locked.`); return; }
      const batchId = currentGesture?.id ?? createHistoryBatchId();
      if (!currentGesture) gestureRef.current = { key: event.key, modifiers, selection: selectionKey,
        targetId: element.id, id: batchId, cancelled: false };
      if (event.altKey) void resize(arrow[0] * step, arrow[1] * step, batchId).catch(() => undefined);
      else void nudge(arrow[0] * step, arrow[1] * step, batchId).then(() => {
        setMessage(describeGeometry({ ...target, x: target.x + arrow[0] * step, y: target.y + arrow[1] * step }));
      }).catch(() => undefined);
      return;
    }
    if (event.key === 'Enter' && !event.repeat && !event.shiftKey && !event.altKey
      && hasPrimaryModifier(event, platform)) {
      handled();
      if (!selectedIds.includes(element.id)) { selectElements([element.id]); return; }
      if (element.type === 'text' && !element.payload.locked && element.payload.visible !== false
        && !(element.payload as { binding?: unknown }).binding) beginTextEdit(element.id);
      return;
    }
    // Leave modified application shortcuts to the window handler. Space keeps
    // its local Shift selection modifier, and arrows were handled above.
    if (event.altKey) return;
    if (event.key === ' ' && (event.metaKey || event.ctrlKey)) return;
    if (event.key !== ' ' && (event.metaKey || event.ctrlKey || event.shiftKey)) return;
    if (event.repeat) return;

    switch (event.key) {
      case 'PageDown': handled(); if (index < elements.length - 1) focusElement(elements[index + 1].id); return;
      case 'PageUp': {
        handled();
        const previous = elements[(index < 0 ? elements.length : index) - 1];
        if (previous) focusElement(previous.id);
        return;
      }
      case 'Home': handled(); focusElement(elements[0].id); return;
      case 'End': handled(); focusElement(elements[elements.length - 1].id); return;
      case 'Enter': handled(); selectElements([element.id]); return;
      case ' ':
        handled();
        if (event.shiftKey && !event.ctrlKey && !event.metaKey) {
          selectElements(selectedIds.includes(element.id) ? selectedIds.filter((id) => id !== element.id) : [...selectedIds, element.id]);
        } else if (!event.shiftKey && !event.ctrlKey && !event.metaKey) {
          selectElements([element.id]);
        }
        return;
      case 'Escape':
        handled();
        clearSelection();
        return;
      case 'Delete':
      case 'Backspace': {
        handled();
        if (!selectedIds.includes(element.id)) { selectElements([element.id]); return; }
        if (pendingDeleteFocus.current) return;
        setMessage('');
        const pending = {
          focusedId: element.id,
          selectedIds: [...selectedIds],
          candidates: [
            element.id,
            ...elements.slice(index + 1).map((item) => item.id),
            ...elements.slice(0, index).reverse().map((item) => item.id),
          ],
        };
        pendingDeleteFocus.current = pending;
        void deleteSelected().then((count) => {
          if (count === 0) {
            if (pendingDeleteFocus.current === pending) pendingDeleteFocus.current = null;
            if (selectedIds.every((id) => elements.find((item) => item.id === id)?.payload.locked)) {
              setMessage(`${describeElement(element)} is locked.`);
            }
            return;
          }
          const deleted = selectedIds.length === 1 ? describeElement(element) : `${count} element${count === 1 ? '' : 's'}`;
          setMessage(`Deleted ${deleted}. Press Command or Control Z to undo.`);
        }).catch(() => {
          if (pendingDeleteFocus.current === pending) pendingDeleteFocus.current = null;
        });
        return;
      }
      default:
    }
  }, [beginTextEdit, clearSelection, deleteSelected, elements, focusElement, isCanvasInteracting, nudge, overlays, resize, selectElements, selectedIds, selectionKey, platform]);

  // Konva clicks and F6 focus the panel itself. Its current selection is the
  // keyboard anchor, even if a different option was last focused with Tab.
  useLayoutEffect(() => {
    const panel = listboxRef.current?.closest<HTMLElement>('[data-shortcut-panel="canvas"]');
    if (!panel) return;
    const onPanelKey = (event: globalThis.KeyboardEvent) => {
      if (event.target !== panel || event.ctrlKey || event.metaKey) return;
      const resizeKey = event.altKey && ARROWS[event.key];
      if (!resizeKey && !['PageUp', 'PageDown', 'Home', 'End', 'Enter', ' '].includes(event.key)) return;
      const index = elements.findIndex((element) => element.id === selectedIds[0]);
      if (index < 0 && resizeKey) return;
      const anchor = elements[index] ?? elements[0];
      if (anchor) onKeyDown(event, anchor, index);
    };
    panel.addEventListener('keydown', onPanelKey);
    return () => panel.removeEventListener('keydown', onPanelKey);
  }, [elements, onKeyDown, selectedIds]);

  return (
    <>
      <span id={helpId} className="sr-only">
        Page Up and Page Down move between elements. Arrow keys move the selection, Alt plus arrows resize it, Shift makes the step 10 pixels, Delete removes it and Escape clears the selection.
      </span>
      <div
        ref={listboxRef}
        role="listbox"
        tabIndex={-1}
        aria-label="Slide elements"
        aria-multiselectable="true"
        aria-describedby={helpId}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || (event.key !== 'Delete' && event.key !== 'Backspace')
            || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          event.stopPropagation();
          const command = menuCommandForEvent(event.nativeEvent);
          if (command) menuCommandClaimRegistry.claim(command);
        }}
        className="pointer-events-none absolute inset-0"
      >
        {elements.map((element, index) => (
          <div
            key={element.id}
            ref={(node) => {
              if (node) optionRefs.current.set(element.id, node);
              else optionRefs.current.delete(element.id);
            }}
            role="option"
            aria-selected={selectedIds.includes(element.id)}
            aria-label={describeElement(element)}
            aria-posinset={index + 1}
            aria-setsize={elements.length}
            tabIndex={element.id === tabStopId ? 0 : -1}
            onFocus={() => setFocusedId(element.id)}
            onKeyDown={(event) => onKeyDown(event, element, index)}
            className={cn(
              'pointer-events-none absolute origin-top-left rounded-control outline-none',
              'focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1',
            )}
            style={{
              left: sceneOffsetX + element.x * sceneScale,
              top: sceneOffsetY + element.y * sceneScale,
              width: Math.max(1, element.width * sceneScale),
              height: Math.max(1, element.height * sceneScale),
              transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
            }}
          />
        ))}
      </div>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">{message}</div>
    </>
  );
}
