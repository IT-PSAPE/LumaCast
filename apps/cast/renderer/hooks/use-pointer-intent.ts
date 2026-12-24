import { useEffect, useRef } from 'react';

/** Long enough to leave out what the pointer only passes on its way. */
const INTENT_DELAY_MS = 80;

/** Calls back once the pointer rests on an element, which is usually just before it is used, and when it has left again. */
export function usePointerIntent(onIntent: () => void, onEnd?: () => void) {
  const timer = useRef<number | undefined>(undefined);
  const endRef = useRef<(() => void) | undefined>(undefined);
  const end = () => {
    window.clearTimeout(timer.current);
    endRef.current?.();
    endRef.current = undefined;
  };
  useEffect(() => end, []);
  return {
    onPointerEnter() {
      end();
      timer.current = window.setTimeout(() => {
        endRef.current = onEnd;
        onIntent();
      }, INTENT_DELAY_MS);
    },
    onPointerLeave: end,
  };
}
