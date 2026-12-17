import type { KeyboardEvent } from 'react';

/**
 * Independent selectors/color fields inside a toolbar remain ordinary tab
 * stops. Let their own handler run, then keep horizontal arrows from reaching
 * the toolbar's roving action sequence. Modified arrows remain available to
 * the workspace hotkeys.
 */
export function stopToolbarRovingForIndependentControl(event: KeyboardEvent<HTMLElement>): void {
  if (
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
  ) {
    event.stopPropagation();
  }
}
