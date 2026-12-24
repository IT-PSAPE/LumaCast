import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@lumacast/ui';
import { useLatest } from './hooks';
import {
  addFrame, addLoaded, allLoaded, coarseFirst, hasFrame, isWholeView, nearestFrame, peakBetween, slotsFor, spanOfSlots, type Frame, type Loaded, type Slot, type Span, type WavePart,
} from './view';

const filmHeight = 46;
/** Long enough that dragging the bar does not ask for every view it passes. */
const settleDelay = 120;

/** When a picture or the sound could not be read, which an export under way can cause, it is asked for again after these. */
const retryDelays = [2000, 6000, 18_000];
/** As many as the main process makes at once. More would only wait there, after the view has moved on. */
const framesAtOnce = 2;

interface PartProps {
  id: string;
  view: Span;
  width: number;
  duration: number;
  /** What is still missing is asked for again when this changes. */
  locked: boolean;
}

/** Runs once the view has settled, and at once the first time. */
function useSettled(ready: boolean, work: (isCurrent: () => boolean) => Promise<void>, over: readonly unknown[]) {
  const latest = useLatest(work);
  const started = useRef(false);
  useEffect(() => {
    if (!ready) return;
    let current = true;
    const timer = setTimeout(() => {
      started.current = true;
      void latest.current(() => current);
    }, started.current ? settleDelay : 0);
    return () => { current = false; clearTimeout(timer); };
    // The caller names what the work depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, latest, ...over]);
}

function useAlive() {
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return alive;
}

const pause = (delay: number) => new Promise<void>((resolve) => { setTimeout(resolve, delay); });

/** One picture for each slot, asked for one by one, so that they show as they come and a view that has gone stops costing. */
function useFrames(slots: Slot[], { id, view, width, duration, locked }: PartProps, slotWidth: number): Frame[] {
  const [frames, setFrames] = useState<Frame[]>([]);
  const alive = useAlive();
  const length = (slotWidth / Math.max(1, width)) * (view.end - view.start);
  useSettled(slots.length > 0, async (isCurrent) => {
    const whole = isWholeView(view, duration);
    let missing = coarseFirst(slots.length).map((place) => slots[place]!).filter(({ time }) => !hasFrame(frames, time, length));
    for (const delay of [0, ...retryDelays]) {
      if (delay) await pause(delay);
      const waiting = missing;
      missing = [];
      const work = async () => {
        for (let slot = waiting.shift(); slot && isCurrent(); slot = waiting.shift()) {
          const { index, time } = slot;
          const answer = await window.recast.strip(id, index * length, Math.min(duration, (index + 1) * length), 1).catch(() => null);
          const source = answer?.frames[0];
          if (!source) missing.push(slot);
          else if (alive.current) setFrames((known) => addFrame(known, { time, source, span: length, whole }));
        }
      };
      await Promise.all(Array.from({ length: framesAtOnce }, work));
      if (!missing.length || !isCurrent()) return;
    }
  }, [slots, locked]);
  return frames;
}

/** Pictures along the timeline. A closer view first reuses the nearest pictures it has, then swaps in its own. */
export const Film = memo(function Film({ ratio, ...part }: PartProps & { ratio: number }) {
  const { view, width, duration } = part;
  const slotWidth = Math.max(28, Math.min(160, Math.round(filmHeight * ratio)));
  const slots = useMemo(() => slotsFor(view, width, slotWidth, duration), [view, width, slotWidth, duration]);
  const frames = useFrames(slots, part, slotWidth);

  return <div aria-hidden className="absolute inset-x-0 top-0 overflow-hidden" style={{ height: filmHeight }}>
    {frames.length ? slots.map(({ index, left, time }) => (
      <img key={index} alt="" draggable={false} src={frames[nearestFrame(frames, time)]!.source}
        className="absolute top-0 h-full max-w-none object-cover" style={{ left, width: slotWidth }} />
    )) : null}
  </div>;
});

/**
 * The sound of the view. A late answer for a view that has gone is dropped, unless it covers the whole file:
 * on a long file that takes seconds, and it is what every closer view starts from.
 */
function useWave(slots: Slot[], { id, view, width, duration, locked }: PartProps, pitch: number): WavePart[] {
  const [loaded, setLoaded] = useState<Loaded<WavePart>>({ close: [] });
  const alive = useAlive();
  const have = useRef<Slot[]>(null);
  useSettled(slots.length > 0, async (isCurrent) => {
    if (have.current === slots) return;
    const whole = isWholeView(view, duration);
    const span = spanOfSlots(slots, view, width, pitch, duration);
    for (const delay of [0, ...retryDelays]) {
      if (delay) await pause(delay);
      if (!isCurrent()) return;
      const peaks = (await window.recast.wave(id, span.start, span.end, slots.length).catch(() => null))?.peaks;
      if (!peaks?.length) continue;
      if (alive.current && (isCurrent() || whole)) {
        have.current = slots;
        setLoaded((known) => addLoaded(known, { ...span, peaks }, whole));
      }
      return;
    }
  }, [slots, locked]);
  return useMemo(() => allLoaded(loaded), [loaded]);
}

const looks = {
  video: { pitch: 4, stroke: 2, className: 'bottom-1 h-5 text-tertiary' },
  sound: { pitch: 6, stroke: 3, className: 'top-[19%] h-[62%] text-brand' },
} as const;

/** The sound along the timeline, drawn as one path. */
export const Wave = memo(function Wave({ look, ...part }: PartProps & { look: keyof typeof looks }) {
  const { view, width, duration } = part;
  const { pitch, stroke, className } = looks[look];
  const slots = useMemo(() => slotsFor(view, width, pitch, duration), [view, width, pitch, duration]);
  const parts = useWave(slots, part, pitch);

  const path = useMemo(() => {
    if (!parts.length) return '';
    const half = ((pitch / Math.max(1, width)) * (view.end - view.start)) / 2;
    return slots.map(({ left, time }) => {
      // Never shorter than a dot, so silence still reads as sound.
      const tall = Math.max(2, peakBetween(parts, time - half, time + half) * 100);
      return `M${(left + pitch / 2).toFixed(1)} ${(50 - tall / 2).toFixed(1)}V${(50 + tall / 2).toFixed(1)}`;
    }).join('');
  }, [parts, slots, pitch, width, view]);

  return <svg aria-hidden preserveAspectRatio="none" viewBox={`0 0 ${Math.max(1, width)} 100`} className={cn('absolute left-0 w-full', className)}>
    <path d={path} stroke="currentColor" strokeWidth={stroke} vectorEffect="non-scaling-stroke" fill="none" />
  </svg>;
});
