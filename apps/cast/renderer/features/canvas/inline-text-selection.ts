import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { isRangeCollapsed, type RichBody, type RichRange } from '@lumacast/composition';
import { domRangeFromRich } from './inline-text-model';
import { SELECTION_HIGHLIGHT, highlightRegistry } from './inline-text-style';

// How far the rendered text starts above the frame's top edge (negative while
// content overflows upward), read from the DOM so the toolbar can sit above the
// text rather than over its first line. Not part of the text geometry itself —
// that is pure CSS (see the frame's flex rule). Re-measured when the frame
// height or scene scale changes and whenever the editable resizes.
export function useTextOverflowTop(editorRef: RefObject<HTMLElement | null>, frameHeight: number | undefined, sceneScale: number): number {
  const [overflowTop, setOverflowTop] = useState(0);
  useLayoutEffect(() => {
    const root = editorRef.current;
    if (!root) return;
    const measure = () => setOverflowTop(Math.min(0, root.offsetTop));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [editorRef, frameHeight, sceneScale]);
  return overflowTop;
}

// While a toolbar field holds focus the document selection is gone, so paint
// the tracked range through the CSS Custom Highlight API: the browser draws it
// at the true glyph positions and no DOM node is touched. Cleared as soon as
// the editor is focused again (the native selection takes over). `body` is a
// dependency because a re-render of the DOM invalidates the painted range.
export function useRangeHighlight(editorRef: RefObject<HTMLElement | null>, range: RichRange | null, editorHasFocus: boolean, body: RichBody): void {
  useEffect(() => {
    const root = editorRef.current;
    const registry = highlightRegistry();
    if (!root || !registry) return;
    if (editorHasFocus || !range || isRangeCollapsed(range)) {
      registry.delete(SELECTION_HIGHLIGHT);
      return;
    }
    const domRange = domRangeFromRich(root, range);
    if (!domRange) return;
    registry.set(SELECTION_HIGHLIGHT, new Highlight(domRange));
    return () => { registry.delete(SELECTION_HIGHLIGHT); };
  }, [editorRef, editorHasFocus, range, body]);
}
