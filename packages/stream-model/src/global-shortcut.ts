/** Validates persisted and captured system-wide shortcuts before Electron sees them. */
const MODIFIERS: Record<string, string> = {
  control: 'Control', ctrl: 'Control', alt: 'Alt', option: 'Alt', shift: 'Shift',
  super: 'Super', meta: 'Super', command: 'Super', cmd: 'Super', win: 'Super',
};
const KEY_ALIASES: Record<string, string> = {
  esc: 'Escape', escape: 'Escape', return: 'Enter', enter: 'Enter', space: 'Space',
  spacebar: 'Space', tab: 'Tab', pageup: 'PageUp', pagedown: 'PageDown',
  capslock: 'Capslock', numlock: 'Numlock', scrolllock: 'Scrolllock',
  backspace: 'Backspace', delete: 'Delete', insert: 'Insert',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right',
  arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right',
  home: 'Home', end: 'End', volumeup: 'VolumeUp', volumedown: 'VolumeDown',
  volumemute: 'VolumeMute', medianexttrack: 'MediaNextTrack',
  mediaprevioustrack: 'MediaPreviousTrack', mediastop: 'MediaStop',
  mediaplaypause: 'MediaPlayPause', printscreen: 'PrintScreen', plus: 'Plus',
};
const PUNCTUATION = new Set([')', '!', '@', '#', '$', '%', '^', '&', '*', '(', ':', ';', '=', '<', ',', '_', '-', '>', '.', '?', '/', '~', '`', '{', ']', '[', '|', '\\', '}', '"']);
const MODIFIER_ORDER = ['Control', 'Alt', 'Shift', 'Super'];

// App-wide, native menu, and scoped shortcuts documented in keyboard-shortcuts.md.
// Reserve their Control and Command spellings on every platform because a saved
// collection can move between operating systems.
const APP_MOD_KEYS = new Set([
  ',', '/', 'K', 'A', 'C', 'X', 'V', 'D', 'S', 'Z', 'Y', 'F', 'I', 'G',
  'N', 'O', 'E', 'P', 'R', 'U', 'B', 'Enter',
  '1', '2', '3', '4', '5', '6', '7', 'Backspace',
]);
const APP_MOD_SHIFT_KEYS = new Set(['Z', 'G', 'N', 'P', 'S', 'L', 'E', 'R', 'Backspace']);
const NATIVE_MOD_SHIFT_KEYS = new Set(['I', 'J', 'C', 'T', 'Delete']);
const OS_MOD_KEYS = new Set(['Q', 'W', 'H', 'M', 'L', 'Tab', 'Space', 'Escape']);
const OS_ALT_KEYS = new Set(['Tab', 'Escape', 'Space', 'F4']);
const NAVIGATION_KEYS = new Set(['Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown']);

function reservedReason(modifiers: Set<string>, key: string, platform?: string): string | null {
  const control = modifiers.has('Control');
  const alt = modifiers.has('Alt');
  const shift = modifiers.has('Shift');
  const superKey = modifiers.has('Super');
  if (control && superKey) return 'Control and Command cannot be combined in a global shortcut.';
  if (!control && !alt && !superKey) return 'Use Control, Alt, or Command with another key; Shift alone is unsafe.';
  if (key === 'PrintScreen') return 'Print Screen is reserved by the operating system.';
  if (superKey && shift && !control && !alt && (key === 'Q' || key === 'M')) return 'That shortcut is reserved by the operating system.';
  if (['Capslock', 'Numlock', 'Scrolllock', 'VolumeUp', 'VolumeDown', 'VolumeMute', 'MediaNextTrack', 'MediaPreviousTrack', 'MediaStop', 'MediaPlayPause'].includes(key)) return 'That key is reserved for system or media controls.';
  if ((control || superKey) && !alt && ['Tab', 'Space', 'Escape'].includes(key)) return 'That shortcut is reserved by the operating system.';
  if ((control || superKey) && !alt && NAVIGATION_KEYS.has(key)) return 'That shortcut is reserved for text or app navigation.';
  if (alt && NAVIGATION_KEYS.has(key)) return 'That shortcut is reserved for app or operating system navigation.';
  if ((control || superKey) && !alt && ['+', 'Plus', '-', '=', '0'].includes(key)) return 'That shortcut is reserved for native zoom.';
  if ((control || superKey) && shift && !alt && NATIVE_MOD_SHIFT_KEYS.has(key)) return 'That shortcut is reserved by the native window.';
  if ((control || superKey) && alt && ['I', 'J', 'C', 'Escape'].includes(key)) return 'That shortcut is reserved by the native window or operating system.';
  if ((control || superKey) && !alt && !shift) {
    if (platform === 'darwin' && superKey && key === 'Q') return 'That shortcut is reserved for Quit on macOS.';
    if (platform === 'darwin' && superKey && key === 'W') return 'That shortcut is reserved for Close Window on macOS.';
    if (APP_MOD_KEYS.has(key)) return 'That shortcut is reserved by LumaCast.';
    if (OS_MOD_KEYS.has(key)) return 'That shortcut is reserved for system or window commands.';
  }
  if ((control || superKey) && !alt && shift && APP_MOD_SHIFT_KEYS.has(key)) return 'That shortcut is reserved by LumaCast.';
  if (alt && !control && !superKey && OS_ALT_KEYS.has(key)) return 'That shortcut is reserved by the operating system.';
  if (alt && !control && !superKey && (key === '1' || key === '2')) return 'That shortcut is reserved by LumaCast.';
  if (alt && !control && !superKey && /^[A-Z]$/.test(key)) return 'Alt plus a letter is reserved for menus or text entry.';
  if (superKey && !alt && /^[0-9]$/.test(key)) return 'Command plus a number is reserved by LumaCast or the operating system.';
  if (control && alt && (key === 'Delete' || key === 'Backspace' || NAVIGATION_KEYS.has(key))) return 'That shortcut is reserved by the operating system.';
  if (control && alt && /^F[1-8]$/.test(key)) return 'That shortcut is reserved by the operating system.';
  if (control && alt && ['Tab', 'Space', 'Escape'].includes(key)) return 'That shortcut is reserved by the operating system.';
  if (control && alt && (/^[A-Z0-9]$/.test(key) || PUNCTUATION.has(key))) return 'Control plus Alt with a typing key can produce AltGraph text.';
  if (control && shift && !alt && key === 'Escape') return 'That shortcut is reserved by the operating system.';
  if (control && !alt && !superKey && key === 'Escape') return 'That shortcut is reserved by the operating system.';
  if (shift && !control && !alt && !superKey && key === 'F10') return 'That shortcut opens the system context menu.';
  return null;
}

export function formatGlobalShortcut(value: string, platform?: string): string {
  const parts = value.split('+');
  const mac = platform === 'darwin';
  if (mac && parts.includes('Super')) {
    parts.splice(parts.indexOf('Super'), 1);
    parts.unshift('Cmd');
  }
  return parts.map(part => {
    if (part === 'Control') return 'Ctrl';
    if (mac && part === 'Alt') return 'Option';
    if (platform === 'win32' && part === 'Super') return 'Win';
    if (part === '.') return 'Period';
    if (part === ',') return 'Comma';
    return part;
  }).join('+');
}

export function unavailableGlobalShortcut(value: string, platform: string): string {
  return `The system couldn’t register ${formatGlobalShortcut(value, platform)}. It may already be in use. Try another combination.`;
}

/** Returns an Electron accelerator, or '' for an unassigned binding. */
export function normalizeGlobalShortcut(value: string, platform?: string): string {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > 64 || /\s/.test(value)) throw new Error('Enter a valid global shortcut.');
  const pieces = value.split('+');
  if (pieces.some((piece) => !piece)) throw new Error('Enter a valid global shortcut.');
  const modifiers = new Set<string>();
  let key = '';
  for (const piece of pieces) {
    const lower = piece.toLowerCase();
    if (lower === 'altgr' || lower === 'altgraph') throw new Error('AltGraph is reserved for text entry.');
    const modifier = Object.hasOwn(MODIFIERS, lower) ? MODIFIERS[lower] : undefined;
    if (modifier) {
      if (modifiers.has(modifier)) throw new Error('A shortcut cannot repeat a modifier.');
      modifiers.add(modifier);
      continue;
    }
    if (key) throw new Error('A global shortcut must have exactly one non-modifier key.');
    const upper = piece.toUpperCase();
    if (/^[A-Z0-9]$/.test(upper) || /^F([1-9]|1[0-9]|2[0-4])$/.test(upper)) key = upper;
    else key = (Object.hasOwn(KEY_ALIASES, lower) ? KEY_ALIASES[lower] : undefined) ?? (PUNCTUATION.has(piece) ? piece : '');
    if (!key) throw new Error('Unsupported key. Try a letter, number, function key or punctuation key.');
  }
  if (!key) throw new Error('A global shortcut needs one non-modifier key.');
  // Electron registers the angle characters as shifted punctuation, even
  // when the accelerator string omits Shift. Compare their actual bindings.
  if (key === '>' || key === '<') {
    modifiers.add('Shift');
    key = key === '>' ? '.' : ',';
  }
  if (platform === 'win32' && (modifiers.has('Super') || key === 'F12')) {
    throw new Error('Windows key combinations and F12 are reserved by Windows. Choose another global shortcut.');
  }
  if (platform === 'linux' && modifiers.has('Control') && modifiers.has('Alt') && /^F([1-9]|1[0-2])$/.test(key)) {
    throw new Error(`${value} is reserved for Linux virtual consoles. Choose another global shortcut.`);
  }
  const normalized = [...MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), key].join('+');
  const reason = reservedReason(modifiers, key, platform);
  if (reason) throw new Error(reason.replace(/^That (shortcut|key)/, formatGlobalShortcut(normalized, platform)));
  return normalized;
}
