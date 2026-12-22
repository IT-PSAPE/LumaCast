import { useCallback, useEffect, useRef, useState } from 'react';

const SEND_EVERY_MS = 100;
/** How long the control keeps showing what was asked for before it goes back to what the host says. */
const HOLD_MS = 1500;

/**
 * A control that is dragged. It follows the hand at once and sends at most ten times a second, always ending on the
 * last value. The host's value takes over again once it matches, or when no answer comes.
 */
export function useRemoteValue<T extends string | number>(value: T, send: (next: T) => void): [T, (next: T) => void] {
  const [draft, setDraft] = useState<T | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const pending = useRef<{ value: T } | null>(null);
  const cooldown = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    cooldown.current = null;
    if (!pending.current) return;
    const next = pending.current.value;
    pending.current = null;
    sendRef.current(next);
    cooldown.current = setTimeout(flush, SEND_EVERY_MS);
  }, []);
  const change = useCallback((next: T) => {
    setDraft(next);
    pending.current = { value: next };
    if (cooldown.current === null) flush();
    if (hold.current !== null) clearTimeout(hold.current);
    hold.current = setTimeout(() => setDraft(null), HOLD_MS);
  }, [flush]);

  useEffect(() => { if (draft !== null && draft === value) setDraft(null); }, [draft, value]);
  useEffect(() => () => {
    if (hold.current !== null) clearTimeout(hold.current);
    if (cooldown.current !== null) clearTimeout(cooldown.current);
    if (pending.current) sendRef.current(pending.current.value);
    pending.current = null;
    cooldown.current = null;
  }, []);
  return [draft ?? value, change];
}
