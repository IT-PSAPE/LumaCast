import type { AppCommand, RatingCommand } from "../shared/app-command";

/** Human-readable primary-modifier chord, e.g. undo (same shape as stream's
 *  `primaryShortcutLabel`). */
export function primaryShortcutLabel(
  platform: string | undefined,
  key: string,
  shift = false,
): string {
  if (platform === "darwin") return `${shift ? "⇧" : ""}⌘${key}`;
  return `Ctrl+${shift ? "Shift+" : ""}${key}`;
}

export interface ShortcutEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  target: EventTarget | null;
}

// Native inputs that are not text entry: they keep their own navigation keys, not the letters.
const NON_TEXT_INPUT = ':not([type="range"]):not([type="checkbox"]):not([type="radio"])';
// Widgets that own the whole keyboard: text entry, and popups with typeahead.
const TEXT_ENTRY = `input${NON_TEXT_INPUT},textarea,select,[contenteditable=""],[contenteditable="true"]`;
const OWNS_KEYBOARD = `${TEXT_ENTRY},[role="dialog"],[role="combobox"],[role="listbox"],[role="menu"]`;
// Widgets that own the arrow, Home/End and Page keys but not the letters.
const OWNS_NAVIGATION_KEYS = '[role="slider"],[role="radiogroup"],input[type="range"],input[type="checkbox"],input[type="radio"]';

/** True when typing, a slider, a menu or a dialog owns (some of) the keyboard. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`${OWNS_KEYBOARD},${OWNS_NAVIGATION_KEYS}`) !== null;
}

/** True when the target edits text, where undo/redo belong to the field itself. */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(TEXT_ENTRY) !== null;
}

/** Maps a keydown to an app command, or null. Letter and digit keys must be
 *  bare (no Cmd/Ctrl/Alt/Shift) so Cmd+E (Export), Cmd+G, Ctrl+G and friends
 *  never trigger them. */
export function resolveShortcut(
  event: ShortcutEvent,
  view: "gallery" | "editor",
): AppCommand | null {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest(OWNS_KEYBOARD)) return null;
  if (target?.closest('[data-shortcuts-scope="ignore"]')) return null;
  const key = event.key.toLowerCase();
  const primary = event.metaKey || event.ctrlKey;
  // A focused slider keeps arrows, Home/End and the modified keys; bare letters and digits
  // still reach the app (G for Library must not die because a slider was the last thing used).
  if (target?.closest(OWNS_NAVIGATION_KEYS) && (primary || event.altKey || event.shiftKey || !/^[a-z0-9]$/.test(key))) return null;
  if (primary && !event.altKey && !event.shiftKey && key === "a") return "select-all";
  if (primary || event.altKey) return null;
  if (event.key === "ArrowRight") return "next";
  if (event.key === "ArrowLeft") return "previous";
  if (event.key === "Escape") return "library";
  if (event.shiftKey) return null;
  if (key === "j") return view === "editor" ? "toggle-clipping" : null;
  if (key === "g") return "library";
  if (key === "e") return "edit";
  if (event.repeat) return null;
  if (key === "f") return "favorite";
  if (/^[0-5]$/.test(key)) return `rate-${key}` as RatingCommand;
  return null;
}
