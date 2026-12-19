// Controls own their activation keys even when their browser default has not
// run yet. Composite controls also own navigation and typeahead keys.
const CONTROL = [
  'button', 'a[href]', 'summary', 'select', 'option', 'audio[controls]', 'video[controls]',
  'input[type="button"]', 'input[type="submit"]', 'input[type="reset"]',
  'input[type="checkbox"]', 'input[type="radio"]', 'input[type="range"]',
  'input[type="color"]', 'input[type="file"]',
  '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
  '[role="switch"]', '[role="tab"]', '[role="menuitem"]', '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]', '[role="option"]', '[role="treeitem"]', '[role="gridcell"]',
  '[role="row"]', '[role="slider"]', '[role="spinbutton"]', '[role="scrollbar"]',
  '[role="combobox"]', '[role="listbox"]', '[role="menu"]', '[role="menubar"]',
  '[role="radiogroup"]', '[role="tablist"]', '[role="tree"]', '[role="grid"]',
].join(',');

const NAVIGATION_CONTROL = [
  'select', 'option', 'audio[controls]', 'video[controls]',
  'input[type="checkbox"]', 'input[type="radio"]', 'input[type="range"]',
  '[role="radio"]', '[role="tab"]', '[role="menuitem"]', '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]', '[role="option"]', '[role="treeitem"]', '[role="gridcell"]',
  '[role="row"]', '[role="slider"]', '[role="spinbutton"]', '[role="scrollbar"]',
  '[role="combobox"]', '[role="listbox"]', '[role="menu"]', '[role="menubar"]',
  '[role="radiogroup"]', '[role="tablist"]', '[role="tree"]', '[role="grid"]',
].join(',');

const FOCUSABLE_PANEL = '[data-shortcut-panel], [role="region"][tabindex], [role="grid"][tabindex], [role="listbox"][tabindex]';

export function shortcutPanelForTarget(target: HTMLElement | null): string | null {
  if (!target) return null;
  const explicit = target.closest<HTMLElement>('[data-shortcut-panel]');
  if (explicit) return explicit.dataset.shortcutPanel || null;
  const fallback = target.closest<HTMLElement>('[role="grid"][aria-label], [role="listbox"][aria-label], [role="region"][aria-label]');
  const label = fallback?.getAttribute('aria-label')?.toLowerCase();
  if (label === 'slides' || label === 'slide browser') return 'slide-browser';
  if (label === 'slide elements' || label === 'canvas') return 'canvas';
  return null;
}

export function focusShortcutPanel(backwards: boolean): boolean {
  const panels = [...document.querySelectorAll<HTMLElement>(FOCUSABLE_PANEL)].filter((panel) => {
    if (!panel.hasAttribute('data-shortcut-panel') && panel.closest('[data-shortcut-panel]')) return false;
    if (panel.closest('[aria-hidden="true"], [hidden], [inert]')) return false;
    if (panel.checkVisibility && !panel.checkVisibility({ visibilityProperty: true })) return false;
    const style = window.getComputedStyle(panel);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
  if (panels.length === 0) return false;
  // The last containing panel in DOM order is the innermost panel.
  let current = -1;
  for (let index = panels.length - 1; index >= 0; index -= 1) {
    if (panels[index].contains(document.activeElement)) { current = index; break; }
  }
  const next = current < 0 ? (backwards ? panels.length - 1 : 0)
    : (current + (backwards ? panels.length - 1 : 1)) % panels.length;
  panels[next].focus();
  return document.activeElement === panels[next];
}

export function isControlTarget(target: HTMLElement | null): boolean {
  return Boolean(target?.closest(CONTROL));
}

/** Keep playback on the stable Show panel when a virtualized slide moves or disappears. */
export function focusShowSlideBrowser(target: HTMLElement) {
  if (!target.hasAttribute('data-show-slide')) return;
  target.closest<HTMLElement>('[data-shortcut-panel="slide-browser"]')?.focus({ preventScroll: true });
}

/** Return true only for keys belonging to the focused control. */
export function controlOwnsShortcutKey(event: KeyboardEvent, target: HTMLElement | null): boolean {
  if (!target || event.metaKey || event.ctrlKey || event.altKey) return false;
  const control = target.closest(CONTROL);
  if (!control) return false;

  if (event.key === 'Enter' || event.key === ' ') return true;

  // A button (including a slide tile) has no native arrow or number-key
  // behavior. Keep those keys available for Cast unless a composite owns them.
  if (!control.matches(NAVIGATION_CONTROL)) return false;
  return event.key.startsWith('Arrow')
    || ['Home', 'End', 'PageUp', 'PageDown', 'Delete', 'Backspace'].includes(event.key)
    || event.key.length === 1;
}

// A context-menu trigger handles Delete before the window bubble listener.
// Only the trigger itself owns the key, so child fields and tiles remain local.
export function isContextMenuDeleteTrigger(event: KeyboardEvent): boolean {
  return (event.key === 'Delete' || event.key === 'Backspace')
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    && event.target instanceof HTMLElement
    && event.target.hasAttribute('data-context-menu-delete-trigger');
}
