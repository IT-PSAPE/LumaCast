import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';

/** The assistant owns plain key presses only. Leave composition and chords alone. */
export function isPlainAgentKey(event: KeyboardEvent): boolean {
  return !event.isComposing && event.key !== 'Dead' && !event.getModifierState?.('AltGraph')
    && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
}

/** Buttons activate on a fresh press. Space must be released on the same button. */
export function useAgentButtonKeys(scope?: unknown) {
  const pressed = useRef<{ button: HTMLButtonElement; scope: unknown } | null>(null);
  useEffect(() => {
    const cancel = () => { pressed.current = null; };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);
  return {
    onKeyDownCapture(event: ReactKeyboardEvent<HTMLElement>) {
      const button = event.target;
      if (!(button instanceof HTMLButtonElement) || (event.key !== 'Enter' && event.key !== ' ')) {
        pressed.current = null;
        return;
      }
      if (!isPlainAgentKey(event.nativeEvent) || event.repeat || document.activeElement !== button) {
        if (!event.repeat || !isPlainAgentKey(event.nativeEvent)) pressed.current = null;
        event.preventDefault();
        return;
      }
      pressed.current = null;
      if (event.key === ' ') {
        event.preventDefault();
        pressed.current = { button, scope };
      }
    },
    onKeyUpCapture(event: ReactKeyboardEvent<HTMLElement>) {
      if (event.key !== ' ') return;
      const previous = pressed.current;
      pressed.current = null;
      if (!(event.target instanceof HTMLButtonElement)) return;
      event.preventDefault();
      if (previous?.button === event.target && previous.scope === scope
        && document.activeElement === event.target && isPlainAgentKey(event.nativeEvent)) {
        event.target.click();
      }
    },
    onBlurCapture() { pressed.current = null; },
  };
}
