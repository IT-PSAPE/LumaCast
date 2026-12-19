// Shared capture classification for native Cast and Stream shortcut recorders.
import { formatGlobalShortcut, normalizeGlobalShortcut } from './global-shortcut';

export interface HotkeyCaptureKeyEvent {
  key: string;
  code?: string;
  repeat: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  getModifierState?: (key: 'AltGraph') => boolean;
}

export type HotkeyCaptureResult =
  | { kind: 'ignore' }
  | { kind: 'cancel' }
  | { kind: 'clear' }
  | { kind: 'invalid'; error: string }
  | { kind: 'accelerator'; value: string };

const MODIFIERS = new Set(['Control', 'Alt', 'Shift', 'Meta']);
const PUNCTUATION_CODES: Record<string, string> = {
  Period: '.', Comma: ',', BracketLeft: '[', BracketRight: ']', Slash: '/', Backslash: '\\',
  Semicolon: ';', Minus: '-', Equal: '=', Backquote: '`',
};

function baseKey(event: HotkeyCaptureKeyEvent, platform?: string): string {
  const { key, code } = event;
  if (MODIFIERS.has(key)) return '';
  // On Mac, Option can replace the typed character with a symbol such as
  // ≥. Recover the underlying key without dropping any held modifiers.
  if (platform === 'darwin' && event.altKey && code && /^[^\x00-\x7f]$/u.test(key)) {
    if (Object.hasOwn(PUNCTUATION_CODES, code)) return PUNCTUATION_CODES[code];
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  }
  if (key === ' ') return 'Space';
  if (key === '+') return 'Plus';
  if (key.startsWith('Arrow')) return key.slice(5);
  return /^[a-z]$/i.test(key) ? key.toUpperCase() : key;
}

function modifierKeys(event: HotkeyCaptureKeyEvent) {
  return [
    event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Super',
  ].filter(Boolean);
}

export function hotkeyCaptureLabel(event: HotkeyCaptureKeyEvent, platform?: string): string {
  const parts = [...modifierKeys(event), baseKey(event, platform)];
  return formatGlobalShortcut(parts.filter(Boolean).join('+'), platform);
}

export function acceleratorFromKeyEvent(event: HotkeyCaptureKeyEvent, platform?: string): string | null {
  const key = baseKey(event, platform);
  if (!key || key === 'AltGraph' || key === 'Dead') return null;
  const modifiers = modifierKeys(event);
  if (!modifiers.length) return null;
  if (key.length !== 1 && !/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)
    && !['Space', 'Plus', 'Up', 'Down', 'Left', 'Right', 'Escape', 'Enter'].includes(key)) return null;
  return [...modifiers, key].join('+');
}

export function classifyHotkeyCapture(event: HotkeyCaptureKeyEvent, platform?: string): HotkeyCaptureResult {
  const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
  if (plain && event.key === 'Escape') return { kind: 'cancel' };
  if (plain && (event.key === 'Backspace' || event.key === 'Delete')) return { kind: 'clear' };
  if (event.isComposing || event.key === 'Dead' || event.key === 'AltGraph' || event.getModifierState?.('AltGraph')) {
    return { kind: 'invalid', error: 'Composition and AltGraph keys are reserved for text entry.' };
  }
  if (MODIFIERS.has(event.key)) return { kind: 'ignore' };
  const label = hotkeyCaptureLabel(event, platform);
  if (plain || (event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey)) {
    const modifiers = platform === 'darwin' ? 'Cmd, Ctrl or Option' : 'Ctrl or Alt';
    const reason = plain ? `${label} needs a modifier.` : 'Shift alone isn’t enough.';
    return { kind: 'invalid', error: `${reason} Hold ${modifiers} before pressing the key. Try Ctrl+Shift+F8.` };
  }
  const accelerator = acceleratorFromKeyEvent(event, platform);
  if (!accelerator || /[^\x00-\x7f]/.test(accelerator)) {
    return { kind: 'invalid', error: `${label} isn’t supported. Try a letter, number, function key or punctuation such as a period.` };
  }
  try { return { kind: 'accelerator', value: normalizeGlobalShortcut(accelerator, platform) }; }
  catch (error) {
    const message = error instanceof Error ? error.message : 'Try another combination.';
    return { kind: 'invalid', error: message.startsWith(label) ? message : `${label} — ${message}` };
  }
}
