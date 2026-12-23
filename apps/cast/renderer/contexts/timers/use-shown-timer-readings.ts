import { useMemo, useRef } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideElement, TimerReading } from '@lumacast/composition';
import { useTimers } from './timers-context';

type TimerReadings = Readonly<Record<Id, TimerReading>>;

const NO_READINGS: TimerReadings = {};

function addTimerIds(elements: readonly SlideElement[], ids: Set<Id>): Set<Id> {
  for (const { payload } of elements) {
    if ('binding' in payload && payload.binding?.kind === 'timer' && payload.binding.timerId) ids.add(payload.binding.timerId);
    if ('children' in payload && payload.children) addTimerIds(payload.children, ids);
  }
  return ids;
}

function pickReadings(ids: ReadonlySet<Id>, readings: TimerReadings, previous: TimerReadings): TimerReadings {
  const picked = Object.fromEntries([...ids].flatMap((id) => (readings[id] ? [[id, readings[id]]] : [])));
  const keys = Object.keys(picked);
  if (keys.length === Object.keys(previous).length && keys.every((id) => picked[id] === previous[id])) return previous;
  return picked;
}

/**
 * The readings of the timers these elements show. The object stays the same until one of those
 * readings moves: whatever is drawn or sent from it, an NDI sender above all, starts over when it changes.
 */
export function useShownTimerReadings(elements: readonly SlideElement[]): TimerReadings {
  const { readings } = useTimers();
  const ids = useMemo(() => addTimerIds(elements, new Set()), [elements]);
  const previous = useRef(NO_READINGS);
  previous.current = pickReadings(ids, readings, previous.current);
  return previous.current;
}
