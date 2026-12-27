import { useCallback, useEffect, useRef, useState } from 'react';
import type { Still, StillQueue, TakeStill } from '../shared/stills';

/**
 * Stills of the things a pane offers, one after another while the pane is open. A key without an entry is still to come.
 * `keyOf` must be stable. `items` may be a new list each time; only new keys are taken.
 */
export function useStills<Item>(queue: StillQueue, items: readonly Item[], keyOf: (item: Item) => string, take: TakeStill<Item>) {
  const [stills, setStills] = useState<ReadonlyMap<string, Still>>(() => new Map());
  const [round, setRound] = useState(0);
  const latest = useRef({ items, stills, take });
  latest.current = { items, stills, take };
  const stop = useRef<() => void>(() => undefined);
  const paused = useRef(false);
  const keys = JSON.stringify(items.map(keyOf));

  useEffect(() => {
    if (paused.current) return;
    const missing = latest.current.items.filter((item) => !latest.current.stills.has(keyOf(item)));
    const end = queue(missing, (item, signal) => latest.current.take(item, signal),
      (item, still) => setStills((current) => new Map(current).set(keyOf(item), still)));
    stop.current = end;
    return end;
  }, [queue, keyOf, keys, round]);

  /** Closes everything before `action`, and takes what is still missing after it. */
  const during = useCallback((action: () => unknown) => {
    paused.current = true;
    stop.current();
    const resume = () => { paused.current = false; setRound((value) => value + 1); };
    void Promise.resolve(action()).then(resume, resume);
  }, []);
  /** The same, and takes every still again. */
  const renewAfter = useCallback((action: () => unknown) => { setStills(new Map()); during(action); }, [during]);
  return { stills, during, renewAfter };
}
