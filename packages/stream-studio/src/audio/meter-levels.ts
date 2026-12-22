import { useMemo, useSyncExternalStore } from 'react';
import type { StereoLevel } from './audio-meter-model';

export type MeterLevelRecord = Readonly<Record<string, StereoLevel>>;

/**
 * Live levels keyed by source ID, kept outside React state: they change about twelve times a second, on the thread
 * that also composes video. Only the meter that draws a level subscribes to it.
 */
export interface MeterLevels {
  get: () => MeterLevelRecord;
  subscribe: (listener: () => void) => () => void;
}

export interface MeterLevelStore extends MeterLevels {
  update: (change: (current: MeterLevelRecord) => MeterLevelRecord) => void;
  /** False while no meter is on screen, so sampling can rest. */
  observed: () => boolean;
}

export function createMeterLevels(initial: MeterLevelRecord = {}): MeterLevelStore {
  let levels = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => levels,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update: (change) => {
      const next = change(levels);
      if (next === levels) return;
      levels = next;
      for (const listener of listeners) listener();
    },
    observed: () => listeners.size > 0,
  };
}

/** The same levels under other IDs. `project` runs once per change, however many meters read it. */
export function projectMeterLevels(levels: MeterLevels, project: (levels: MeterLevelRecord) => MeterLevelRecord): MeterLevels {
  let source: MeterLevelRecord | null = null;
  let projected: MeterLevelRecord = {};
  return {
    subscribe: levels.subscribe,
    get: () => {
      const current = levels.get();
      if (current !== source) {
        source = current;
        projected = project(current);
      }
      return projected;
    },
  };
}

/** One source's level; undefined while the source has no meter. */
export function useMeterLevel(levels: MeterLevels, sourceId: string): StereoLevel | undefined {
  return useSyncExternalStore(levels.subscribe, () => levels.get()[sourceId]);
}

/** The sources that have a meter. Renders when that set changes, not when a level does. */
export function useMeteredSourceIds(levels: MeterLevels): ReadonlySet<string> {
  const key = useSyncExternalStore(levels.subscribe, () => Object.keys(levels.get()).join('\n'));
  return useMemo(() => new Set(key ? key.split('\n') : []), [key]);
}
