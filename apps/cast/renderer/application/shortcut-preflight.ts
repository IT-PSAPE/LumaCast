// Space can activate a native control, lift a sortable row, take a slide or
// start a transport. Do not let any of those see the key until it is released.
const TEXT = 'input:not([type="button"],[type="submit"],[type="checkbox"],[type="radio"]), textarea, select, audio[controls], video[controls], [contenteditable="true"], .browser-interaction-region';
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']);

function signature(target: HTMLElement) {
  const panel = target.closest('[data-shortcut-panel]');
  return [
    target.closest('[data-shortcut-id]')?.getAttribute('data-shortcut-id'),
    target.getAttribute('aria-pressed'), target.getAttribute('aria-selected'), target.getAttribute('aria-checked'),
    panel?.getAttribute('aria-activedescendant'), panel?.getAttribute('data-shortcut-selection'),
  ].join('\n');
}

function modifiers(event: KeyboardEvent) {
  return [event.metaKey, event.ctrlKey, event.altKey, event.shiftKey].join();
}

export function installShortcutPreflight() {
  const held = new Map<string, string>();
  let pending: { target: HTMLElement; shift: boolean; signature: string; dialog: Element | null } | null = null;
  let replay: KeyboardEvent | null = null;
  let rejected = false;

  function cancel() { pending = null; }
  function reset() { cancel(); held.clear(); rejected = false; }
  function swallow(event: KeyboardEvent) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function down(event: KeyboardEvent) {
    if (event === replay) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    // The recorder consumes its own key events, including overlapping keys.
    // Let it explain an invalid gesture instead of silently hiding its tail.
    if (target.hasAttribute('data-shortcut-recorder')) { cancel(); return; }
    const code = event.code || event.key;
    const isSpace = event.key === ' ' || code === 'Space';
    if (pending && (!isSpace || pending.shift !== event.shiftKey || event.metaKey || event.ctrlKey || event.altKey)) {
      cancel();
      rejected = true;
    }
    if (MODIFIERS.has(event.key)) {
      if (held.size && !event.repeat) rejected = true;
      return;
    }
    if (target.closest(TEXT) || target.isContentEditable || event.isComposing || event.keyCode === 229 || event.key === 'Dead') return;
    if (!event.repeat) held.set(code, modifiers(event));
    if (held.size > 1 || rejected || held.get(code) !== modifiers(event)) {
      rejected = true;
      cancel();
      swallow(event);
      return;
    }
    if (event.key === 'Enter') {
      // Modified Enter must not click a focused button. Only the canvas and,
      // while Preview is shown, the whole Stream page own a non-text chord.
      const edit = !event.altKey && !event.shiftKey && event.metaKey !== event.ctrlKey
        && (target.matches('[data-stream-preview], [data-shortcut-panel="canvas"], [data-shortcut-panel="canvas"] [role="option"]')
          || (!target.closest('[role="dialog"], [role="menu"], [role="listbox"]') && document.querySelector('[data-stream-preview]') !== null));
      if (event.repeat || (!edit && (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey))) swallow(event);
      return;
    }
    if (!isSpace) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.getModifierState('AltGraph')) {
      rejected = true;
      swallow(event);
      return;
    }
    swallow(event);
    if (event.repeat || pending) return;
    pending = { target, shift: event.shiftKey, signature: signature(target), dialog: document.querySelector('[role="dialog"]:not([hidden])') };
  }

  function up(event: KeyboardEvent) {
    const code = event.code || event.key;
    if (held.size && MODIFIERS.has(event.key)) rejected = true;
    held.delete(code);
    // On macOS keyup for a key held under Command may be omitted.
    if (event.key === 'Meta') held.clear();
    if (!held.size) rejected = false;
    if (!pending) return;
    const press = pending;
    cancel();
    if (event.key !== ' ' && code !== 'Space') return;
    // Let controls that explicitly require keyup (e.g. permission prompts)
    // receive the release after their validated keydown. Suppress the browser
    // click because it is handled by the control or emulated below.
    event.preventDefault();
    const { target } = press;
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey !== press.shift || event.isComposing || event.target !== target || !target.isConnected
      || document.activeElement !== target || signature(target) !== press.signature
      || document.querySelector('[role="dialog"]:not([hidden])') !== press.dialog
      || target.closest('[hidden], [inert], [aria-disabled="true"], :disabled')) return;
    replay = new KeyboardEvent('keydown', { key: ' ', code: 'Space', shiftKey: press.shift, bubbles: true, cancelable: true, composed: true });
    try {
      // Synthetic keydowns have no native activation. Only emulate it when
      // no control or shortcut handled the event.
      if (target.dispatchEvent(replay) && !press.shift && target.matches('summary, button, input[type="checkbox"], input[type="radio"], input[type="button"], input[type="submit"]')
        && target === document.activeElement && target.isConnected) target.click();
    } finally { replay = null; }
  }

  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', reset);
  window.addEventListener('focusout', cancel, true);
  window.addEventListener('pointerdown', cancel, true);
  window.addEventListener('compositionstart', cancel, true);
  return () => {
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', reset);
    window.removeEventListener('focusout', cancel, true);
    window.removeEventListener('pointerdown', cancel, true);
    window.removeEventListener('compositionstart', cancel, true);
  };
}
