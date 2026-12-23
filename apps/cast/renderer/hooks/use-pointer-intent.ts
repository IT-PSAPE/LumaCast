import { useEffect, useRef } from 'react';

/** Long enough to leave out what the pointer only passes on its way. */
const INTENT_DELAY_MS = 80;

/** Calls back once the pointer rests on an element, which is usually just before it is used. */
export function usePointerIntent(onIntent: () => void) {
  const timer = useRef<number | undefined>(undefined);
  const cancel = () => { window.clearTimeout(timer.current); };
  useEffect(() => cancel, []);
  return {
    onPointerEnter() {
      cancel();
      timer.current = window.setTimeout(onIntent, INTENT_DELAY_MS);
    },
    onPointerLeave: cancel,
  };
}
