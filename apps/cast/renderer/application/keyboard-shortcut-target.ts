// Controls own their activation keys even when their browser default has not
// run yet. Composite controls also own navigation and typeahead keys.
const CONTROL = [
  'button', 'a[href]', 'summary', 'select', 'option', 'audio[controls]', 'video[controls]',
  '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
  '[role="switch"]', '[role="tab"]', '[role="menuitem"]', '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]', '[role="option"]', '[role="treeitem"]', '[role="gridcell"]',
  '[role="row"]', '[role="slider"]', '[role="spinbutton"]', '[role="scrollbar"]',
  '[role="combobox"]', '[role="listbox"]', '[role="menu"]', '[role="menubar"]',
  '[role="radiogroup"]', '[role="tablist"]', '[role="tree"]', '[role="grid"]',
].join(',');

const NAVIGATION_CONTROL = [
  'select', 'option', 'audio[controls]', 'video[controls]',
  '[role="radio"]', '[role="tab"]', '[role="menuitem"]', '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]', '[role="option"]', '[role="treeitem"]', '[role="gridcell"]',
  '[role="row"]', '[role="slider"]', '[role="spinbutton"]', '[role="scrollbar"]',
  '[role="combobox"]', '[role="listbox"]', '[role="menu"]', '[role="menubar"]',
  '[role="radiogroup"]', '[role="tablist"]', '[role="tree"]', '[role="grid"]',
].join(',');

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
