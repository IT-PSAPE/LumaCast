/** The Copy command of a menu needs the selection, and a text field keeps its own. */
const KEEPS_SELECTION = '[role="menu"], [role="menubar"], [aria-haspopup="menu"], input, textarea, [contenteditable]:not([contenteditable="false"])';

/**
 * A press on anything that cannot be selected lets go of selected text. Chromium itself keeps the highlight there, and
 * in Cast that is nearly everywhere (see `theme.css`), so there would be no way to get rid of it.
 */
export function installSelectionRelease(): () => void {
  const release = (event: PointerEvent) => {
    const selection = window.getSelection();
    if (event.button !== 0 || !selection || selection.isCollapsed || !(event.target instanceof Element)) return;
    const { anchorNode } = selection;
    const holder = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement;
    if (event.target.closest(KEEPS_SELECTION) || holder?.closest(KEEPS_SELECTION)) return;
    if (getComputedStyle(event.target).userSelect === 'none') selection.removeAllRanges();
  };
  document.addEventListener('pointerdown', release, true);
  return () => document.removeEventListener('pointerdown', release, true);
}
