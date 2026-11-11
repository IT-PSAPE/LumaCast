import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Ref that always holds the value from the most recent committed render. Lets an
 * effect or long-lived listener read current props/state without listing them as
 * dependencies (and so without re-subscribing on every change).
 */
export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
