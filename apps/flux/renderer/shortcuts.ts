import type { AppCommand } from '../shared/app-command';

const mac = /^Mac/i.test(navigator.platform);
const MAC = [['ctrl', '⌃'], ['alt', '⌥'], ['shift', '⇧'], ['mod', '⌘']] as const;
/** A shortcut as this system writes it. */
export function keys(combination: string): string {
  const parts = combination.split('+');
  // A Mac menu has its own order for them, with ⌘ next to the letter.
  return mac ? [...MAC.filter(([part]) => parts.includes(part)).map(([, sign]) => sign), ...parts.filter((part) => !MAC.some(([name]) => name === part)).map((part) => (part === 'delete' ? '⌫' : part))].join('') : parts.map((part) => ({ mod: 'Ctrl', shift: 'Shift', alt: 'Alt', delete: 'Delete' })[part] ?? part).join('+');
}

const PLAIN: Record<string, AppCommand> = {
  p: 'pick', x: 'reject', u: 'unflag', 0: 'rate-0', 1: 'rate-1', 2: 'rate-2', 3: 'rate-3', 4: 'rate-4', 5: 'rate-5',
  arrowright: 'next', arrowleft: 'previous', g: 'toggle-grid', z: 'zoom-full', j: 'toggle-clipping',
  e: 'view-edit', c: 'tool-crop', r: 'tool-crop', q: 'tool-retouch', m: 'tool-masks', delete: 'remove', backspace: 'remove',
};
const WITH_MOD: Record<string, AppCommand> = {
  z: 'undo', y: 'redo', a: 'select-all', 0: 'zoom-fit', 1: 'zoom-full', e: 'export', i: 'import-photos', ',': 'settings',
};
const WITH_MOD_SHIFT: Record<string, AppCommand> = { z: 'redo', c: 'copy-edits', v: 'paste-edits', r: 'reset-edits', a: 'auto', i: 'import-folder' };

/** The command a key press stands for, or null. */
export function commandFor(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>): AppCommand | null {
  if (event.altKey) return null;
  const key = event.key.toLowerCase();
  if (event.metaKey || event.ctrlKey) return (event.shiftKey ? WITH_MOD_SHIFT : WITH_MOD)[key] ?? null;
  // Shift with an arrow adds to the selection; the caller reads it from the event.
  return event.shiftKey && !key.startsWith('arrow') ? null : PLAIN[key] ?? null;
}

const TYPING = 'input:not([type=range]):not([type=checkbox]), textarea, select, [contenteditable=true]';
const OWN_ARROWS = 'input[type=range], [role=slider], [role=tab], [role=radio], [role=separator], [role=menu], [role=listbox], [data-own-keys]';

// One that is fading out has done its work.
const OPEN = ['[role=dialog]:not([data-agent-chat])', '[role=alertdialog]', '[role=menu]'].map((one) => `${one}:not([data-closed])`).join();

/** Whether the focused control needs this key itself. */
export function keepsKey(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest(TYPING)) return true;
  // The chat stays open next to the photos: only inside it the keys are its own.
  if (target.closest('[data-agent-chat]') || document.querySelector(OPEN)) return true;
  // Right after a click on a shoot, Delete does not mean the photo that opened.
  if ((key === 'Delete' || key === 'Backspace') && target.closest('[data-shoot]')) return true;
  return /^(Arrow|Delete|Backspace|Home|End)/.test(key) && target.closest(OWN_ARROWS) !== null;
}

/** Gives the keys back to the photos after a press with the pointer. A person who came to a control with Tab keeps it, and so does a press on a photo, a shoot or something that is moved with the arrows. */
export function letGo(event: MouseEvent): void {
  const focused = document.activeElement;
  if (!event.detail || !(focused instanceof HTMLElement) || focused === document.body) return;
  if (focused.closest(`${TYPING}, [data-photo], [data-shoot], [data-own-keys], [role=dialog], [role=alertdialog], [role=menu], [role=listbox]`)) return;
  focused.blur();
}
