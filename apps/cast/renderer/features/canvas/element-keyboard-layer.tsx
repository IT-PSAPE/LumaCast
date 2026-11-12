import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { cn } from '@lumacast/ui';
import { describeElement, describeGeometry, describeSelection } from './element-accessibility';

const MIN_SIZE = 16;

interface ElementKeyboardLayerProps {
  elements: SlideElement[];
  selectedIds: readonly Id[];
  sceneOffsetX: number;
  sceneOffsetY: number;
  sceneScale: number;
  selectElements: (ids: Id[]) => void;
  clearSelection: () => void;
  nudge: (dx: number, dy: number) => Promise<void>;
  commitUpdates: (updates: ElementUpdateInput[]) => Promise<void>;
  deleteSelected: () => Promise<void>;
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
 * - Enter/Space select the focused element; Shift or Ctrl/Cmd+Space toggles it in
 *   a multi-selection.
 * - Arrows nudge the selection by 1px (Shift: 10px); Alt+Arrows resize it by 1px
 *   (Shift: 10px); Delete/Backspace deletes (undoable with Cmd/Ctrl+Z); Escape clears.
 * - A polite live region announces every selection change and move/resize.
 *
 * The overlay never takes pointer events, so mouse editing is unchanged.
 */
export function ElementKeyboardLayer({
  elements, selectedIds, sceneOffsetX, sceneOffsetY, sceneScale,
  selectElements, clearSelection, nudge, commitUpdates, deleteSelected,
}: ElementKeyboardLayerProps) {
  const helpId = useId();
  const optionRefs = useRef(new Map<Id, HTMLDivElement>());
  const [focusedId, setFocusedId] = useState<Id | null>(null);
  const [message, setMessage] = useState('');
  const previousSelection = useRef<string>(selectedIds.join(','));

  const selectionKey = selectedIds.join(',');
  useEffect(() => {
    if (previousSelection.current === selectionKey) return;
    previousSelection.current = selectionKey;
    setMessage(describeSelection(elements, selectedIds));
  }, [elements, selectedIds, selectionKey]);

  const tabStopId = (focusedId && elements.some((element) => element.id === focusedId) ? focusedId : null)
    ?? selectedIds.find((id) => elements.some((element) => element.id === id))
    ?? elements[0]?.id
    ?? null;

  const focusElement = useCallback((id: Id) => {
    setFocusedId(id);
    optionRefs.current.get(id)?.focus();
    selectElements([id]);
  }, [selectElements]);

  const resize = useCallback(async (dw: number, dh: number) => {
    const targets = elements.filter((element) => selectedIds.includes(element.id) && !element.payload.locked);
    if (targets.length === 0) return;
    const updates = targets.map((element) => ({
      id: element.id,
      width: Math.max(MIN_SIZE, element.width + dw),
      height: Math.max(MIN_SIZE, element.height + dh),
    }));
    await commitUpdates(updates);
    const first = targets[0];
    const update = updates[0];
    setMessage(describeGeometry({ ...first, width: update.width, height: update.height }));
  }, [commitUpdates, elements, selectedIds]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>, element: SlideElement, index: number) => {
    const step = event.shiftKey ? 10 : 1;
    const arrow = ARROWS[event.key];
    const handled = (): void => { event.preventDefault(); event.stopPropagation(); };

    if (arrow && !event.metaKey && !event.ctrlKey) {
      handled();
      // Act on the selection, never on a stale one: if focus is on an element
      // that is not selected (it was deselected or the selection came from a
      // pointer click elsewhere), the first press selects it.
      if (!selectedIds.includes(element.id)) { selectElements([element.id]); return; }
      if (event.altKey) void resize(arrow[0] * step, arrow[1] * step).catch(() => undefined);
      else void nudge(arrow[0] * step, arrow[1] * step).then(() => {
        setMessage(describeGeometry({ ...element, x: element.x + arrow[0] * step, y: element.y + arrow[1] * step }));
      }).catch(() => undefined);
      return;
    }
    if (event.altKey || event.metaKey && event.key !== ' ') return;

    switch (event.key) {
      case 'PageDown': handled(); if (index < elements.length - 1) focusElement(elements[index + 1].id); return;
      case 'PageUp': handled(); if (index > 0) focusElement(elements[index - 1].id); return;
      case 'Home': handled(); focusElement(elements[0].id); return;
      case 'End': handled(); focusElement(elements[elements.length - 1].id); return;
      case 'Enter': handled(); selectElements([element.id]); return;
      case ' ':
        handled();
        if (event.shiftKey || event.ctrlKey || event.metaKey) {
          selectElements(selectedIds.includes(element.id) ? selectedIds.filter((id) => id !== element.id) : [...selectedIds, element.id]);
        } else {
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
        const fallback = elements[index + 1] ?? elements[index - 1] ?? null;
        void deleteSelected().then(() => {
          setMessage(`Deleted ${describeElement(element)}. Press Command or Control Z to undo.`);
          if (fallback) setFocusedId(fallback.id);
        }).catch(() => undefined);
        return;
      }
      default:
    }
  }, [clearSelection, deleteSelected, elements, focusElement, nudge, resize, selectElements, selectedIds]);

  return (
    <>
      <span id={helpId} className="sr-only">
        Page Up and Page Down move between elements. Arrow keys move the selection, Alt plus arrows resize it, Shift makes the step 10 pixels, Delete removes it and Escape clears the selection.
      </span>
      <div
        role="listbox"
        aria-label="Slide elements"
        aria-multiselectable="true"
        aria-describedby={helpId}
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
