import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PictureSize } from '@lumacast/media-model';

/** The size of an element, followed as it changes. The element fills space it is given, so this never feeds back into it. */
export function useSize(): [(element: HTMLElement | null) => void, PictureSize] {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState<PictureSize>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setSize((known) => known.width === width && known.height === height ? known : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, size];
}

/** The newest value, for listeners and timers that outlive one render. */
export function useLatest<T>(value: T) {
  const latest = useRef(value);
  useLayoutEffect(() => { latest.current = value; });
  return latest;
}

/** Holds the playhead outside React, so that playing and dragging only redraw what shows the time. */
export class Clock {
  private readonly listeners = new Set<() => void>();
  constructor(public time: number) {}
  set(time: number) {
    if (time === this.time) return;
    this.time = time;
    for (const listener of this.listeners) listener();
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
}

/** Redraws only when what is read from the clock changes. */
export function useClock<T extends string | number>(clock: Clock, read: (time: number) => T): T {
  return useSyncExternalStore(clock.subscribe, () => read(clock.time));
}

/** Runs one piece of work at a time and, when it ends, only the newest of what was asked for meanwhile. */
export function useNewestOnly<T>(work: (input: T) => Promise<void>): (input: T) => void {
  const latest = useLatest(work);
  const state = useRef<{ busy: boolean; next?: { input: T } }>({ busy: false });
  return useCallback((input: T) => {
    const queue = state.current;
    queue.next = { input };
    if (queue.busy) return;
    queue.busy = true;
    void (async () => {
      while (queue.next) {
        const { input: current } = queue.next;
        queue.next = undefined;
        await latest.current(current).catch(() => undefined);
      }
      queue.busy = false;
    })();
  }, [latest]);
}
