import { SHORTCUTS, type ShortcutActionId } from './shortcuts';

/** Format a shared shortcut for Electron, optionally choosing one key from a range. */
export function menuShortcutAccelerator(id: ShortcutActionId, key?: string): string | undefined {
  const shortcut = SHORTCUTS.find((entry) => entry.id === id);
  if (!shortcut) return undefined;
  const accelerator = shortcut.accelerator.other.replace(/^Ctrl\+/, 'CmdOrCtrl+');
  return key ? `${accelerator.slice(0, accelerator.lastIndexOf('+') + 1)}${key}` : accelerator;
}
