import { useCallback, useEffect, useMemo, useState } from 'react';
import type { StageMessage } from '@lumacast/protocol';
import { useFollowsHost } from '../session/session-store';

const same = (left: StageMessage | null, right: StageMessage | null): boolean => (
  left?.text === right?.text && left?.sentAtMs === right?.sentAtMs && left?.clearAtMs === right?.clearAtMs
);

/** The one message on stage. Live like a timer's run state, so it is never saved with the project. */
export function useStageMessage() {
  const [message, setMessage] = useState<StageMessage | null>(null);
  const follows = useFollowsHost();

  const sendMessage = useCallback((text: string, seconds: number | null) => {
    const sentAtMs = Date.now();
    setMessage({ text, sentAtMs, clearAtMs: seconds === null ? null : sentAtMs + seconds * 1000 });
  }, []);
  const clearMessage = useCallback(() => setMessage(null), []);
  /** The host's state arrives again with every other live change. */
  const applyMessage = useCallback((next: StageMessage | null) => setMessage((current) => (same(current, next) ? current : next)), []);

  const clearAtMs = message?.clearAtMs ?? null;
  useEffect(() => {
    if (clearAtMs === null || follows) return undefined;
    const timer = window.setTimeout(clearMessage, Math.max(0, clearAtMs - Date.now()));
    return () => window.clearTimeout(timer);
  }, [clearAtMs, clearMessage, follows]);

  return useMemo(() => ({ message, sendMessage, clearMessage, applyMessage }), [applyMessage, clearMessage, message, sendMessage]);
}
