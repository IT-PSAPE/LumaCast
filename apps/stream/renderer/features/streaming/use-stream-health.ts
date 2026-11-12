import { useEffect, useRef, useState, type RefObject } from 'react';
import { describeChunkHealth, type ChunkHealthMonitor, type ChunkHealthSnapshot } from './chunk-health';

export type StreamHealth = Record<string, ChunkHealthSnapshot>;

const POLL_MS = 1000;

/**
 * Polls each active output's chunk monitor once a second, publishes the
 * snapshots for the status bar and diagnostics, and logs the start of every
 * stall or backpressure episode exactly once.
 */
export function useStreamHealth(monitors: RefObject<Map<string, { health: ChunkHealthMonitor }>>, active: boolean): StreamHealth {
  const [health, setHealth] = useState<StreamHealth>({});
  const warned = useRef(new Set<string>());
  useEffect(() => {
    if (!active) {
      warned.current.clear();
      setHealth((current) => Object.keys(current).length === 0 ? current : {});
      return;
    }
    const poll = () => {
      const next: StreamHealth = {};
      for (const [outputId, { health: monitor }] of monitors.current) {
        const snapshot = monitor.snapshot();
        next[outputId] = snapshot;
        const unhealthy = snapshot.stalled || snapshot.backpressure;
        if (unhealthy && !warned.current.has(outputId)) {
          warned.current.add(outputId);
          console.warn(`[Stream] Output "${outputId}": ${describeChunkHealth(snapshot)}`);
        } else if (!unhealthy) warned.current.delete(outputId);
      }
      setHealth((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    };
    const timer = window.setInterval(poll, POLL_MS);
    return () => window.clearInterval(timer);
  }, [monitors, active]);
  return health;
}
