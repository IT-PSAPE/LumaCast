import { useCallback, useEffect, useState } from 'react';
import { castApi } from '@renderer/runtime/cast-gateway';
import { readableError } from '@renderer/runtime/readable-error';

export type StreamRuntimeStart =
  | { status: 'starting' }
  | { status: 'started' }
  | { status: 'failed'; message: string };

/**
 * Starts the stream runtime in main (idempotent, asks for nothing) and reports how it went. `window.streamApi` may be
 * used only once this reports `started`. `retry` tries again after a failure.
 */
export function useStreamRuntimeStart(): { start: StreamRuntimeStart; retry: () => void } {
  const [start, setStart] = useState<StreamRuntimeStart>({ status: 'starting' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const startRuntime = castApi.startStreamRuntime;
    if (!startRuntime) {
      setStart({ status: 'failed', message: 'Stream needs the desktop app.' });
      return undefined;
    }
    startRuntime().then(
      () => { if (!cancelled) setStart({ status: 'started' }); },
      (error: unknown) => { if (!cancelled) setStart({ status: 'failed', message: readableError(error) }); },
    );
    return () => { cancelled = true; };
  }, [attempt]);

  const retry = useCallback(() => {
    setStart({ status: 'starting' });
    setAttempt((current) => current + 1);
  }, []);

  return { start, retry };
}
