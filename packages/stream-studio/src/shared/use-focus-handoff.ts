import { useLayoutEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

function isEnabled(element: HTMLElement): boolean {
  return !(element as HTMLButtonElement).disabled && element.getAttribute('aria-disabled') !== 'true' && !element.hasAttribute('data-disabled');
}

/**
 * Keeps keyboard focus inside a control "slot" whose focused element is replaced when
 * state changes (Record becomes Pause/Stop, Stop becomes Record, a button becomes
 * disabled while finalizing). Without it the focused node unmounts and focus drops to BODY.
 *
 * Attach the returned handler to the slot's `onClickCapture` (Enter and Space on a button
 * also produce a click). The slot only reclaims focus after the user acted inside it, so a
 * state change caused by a global hotkey or another dock never steals focus. The slot element
 * needs `tabIndex={-1}` so it can hold focus while every control inside is disabled.
 */
export function useFocusHandoff(slotRef: RefObject<HTMLElement | null>, stateKey: string): { onClickCapture: () => void } {
  const interacted = useRef(false);
  const previousKey = useRef(stateKey);
  useLayoutEffect(() => {
    if (previousKey.current === stateKey) return;
    previousKey.current = stateKey;
    const slot = slotRef.current;
    if (!slot || !interacted.current) return;
    const active = document.activeElement;
    const lostFocus = !active || active === document.body || active === slot || !document.contains(active);
    const holdsDisabledControl = active instanceof HTMLElement && slot.contains(active) && !isEnabled(active);
    if (!lostFocus && !holdsDisabledControl) { interacted.current = false; return; }
    const target = [...slot.querySelectorAll<HTMLElement>(FOCUSABLE)].find(isEnabled) ?? null;
    (target ?? slot).focus();
    // Stay armed while the slot itself holds focus (all controls disabled) so the next change hands off again.
    interacted.current = target === null;
  }, [slotRef, stateKey]);
  return { onClickCapture: () => { interacted.current = true; } };
}
