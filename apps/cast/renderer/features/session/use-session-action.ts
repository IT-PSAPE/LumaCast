import { useCallback, useRef, useState } from 'react';
import { readableError } from '@renderer/runtime/readable-error';

export interface SessionAction {
  /** The call under way, by the name it was started with. */
  pending: string | null;
  error: string | null;
  /** Runs one call at a time and keeps its failure for the pop-over to show. */
  run: (name: string, call: () => Promise<unknown>) => void;
}

export function useSessionAction(): SessionAction {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const run = useCallback((name: string, call: () => Promise<unknown>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPending(name);
    setError(null);
    call().catch((cause: unknown) => setError(readableError(cause))).finally(() => {
      busyRef.current = false;
      setPending(null);
    });
  }, []);

  return { pending, error, run };
}
