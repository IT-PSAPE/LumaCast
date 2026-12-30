import { useEffect, useRef, useState } from 'react';

const SAMPLE_MS = 1000;
const WINDOW_MS = 60_000;
/** Fewer than this in a minute is a hiccup nobody sees. */
const NOTICEABLE = 10;

/** Frames one output has missed since it started. */
export interface FrameCount {
  id: string;
  name: string;
  missed: number;
}

export interface FrameProblem extends FrameCount {
  /** How many of them in the last minute. */
  recent: number;
}

/** Turns ever-growing totals into what is going wrong now. */
export function createFrameHistory(): (now: number, counts: readonly FrameCount[]) => FrameProblem[] {
  const history = new Map<string, Array<{ at: number; missed: number }>>();
  return (now, counts) => {
    for (const id of history.keys()) if (!counts.some((count) => count.id === id)) history.delete(id);
    return counts.map((count) => {
      let samples = history.get(count.id);
      // One that is new here, back after a reconnect or lower than before may have a total from long ago.
      if (!samples || samples[samples.length - 1]!.missed > count.missed) history.set(count.id, samples = [{ at: now, missed: count.missed }]);
      samples.push({ at: now, missed: count.missed });
      while (samples[1]!.at <= now - WINDOW_MS) samples.shift();
      return { ...count, recent: count.missed - samples[0]!.missed };
    });
  };
}

function same(a: readonly FrameProblem[], b: readonly FrameProblem[]): boolean {
  return a.length === b.length && a.every((item, index) => {
    const other = b[index]!;
    return item.id === other.id && item.name === other.name && item.missed === other.missed && item.recent === other.recent;
  });
}

/** Every output that has missed frames, and whether it is bad enough right now to say so. */
export function useFrameProblems(counts: readonly FrameCount[]): { problems: FrameProblem[]; noticeable: boolean } {
  const latest = useRef(counts);
  latest.current = counts;
  const [problems, setProblems] = useState<FrameProblem[]>([]);
  useEffect(() => {
    const sample = createFrameHistory();
    const update = () => {
      const next = sample(performance.now(), latest.current).filter(({ missed }) => missed > 0);
      setProblems((current) => same(current, next) ? current : next);
    };
    update();
    const timer = window.setInterval(update, SAMPLE_MS);
    return () => window.clearInterval(timer);
  }, []);
  return { problems, noticeable: problems.some(({ recent }) => recent >= NOTICEABLE) };
}
