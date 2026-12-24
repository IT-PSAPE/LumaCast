/** A part of the file, in seconds. */
export interface Span { start: number; end: number }

/** A frame of ordinary video, for small gaps and for files with no frame rate. */
export const frameLength = 1 / 30;
const smallestLength = 2;
/** From this length down, a tenth of a second is worth reading. */
const closeLength = 600;

export function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

export function lengthOf({ start, end }: Span): number { return end - start; }

/** The least the timeline shows: two seconds, or ten frames of a file shorter than that. */
export function smallestView(duration: number): number {
  return duration > smallestLength ? smallestLength : Math.min(duration, frameLength * 10);
}

export function clampView(view: Span, duration: number): Span {
  const length = clamp(lengthOf(view), smallestView(duration), duration);
  const start = clamp(view.start, 0, duration - length);
  return { start, end: start + length };
}

export function isWholeView(view: Span, duration: number): boolean {
  return view.start <= 0 && view.end >= duration;
}

export function showsTenths(view: Span): boolean { return lengthOf(view) <= closeLength; }

/** Moves the view, at the same closeness, so that it holds a time. Gives the same view back when it already does. */
export function viewHolding(view: Span, time: number, duration: number): Span {
  if (time >= view.start && time <= view.end) return view;
  const half = lengthOf(view) / 2;
  return clampView({ start: time - half, end: time + half }, duration);
}

/** Moves one end of the view, or all of it, by tenths of what it shows. */
export function stepView(view: Span, part: 'start' | 'end' | 'all', steps: number, duration: number): Span {
  const by = (lengthOf(view) / 10) * steps;
  const least = smallestView(duration);
  if (part === 'start') return { start: clamp(view.start + by, 0, view.end - least), end: view.end };
  if (part === 'end') return { start: view.start, end: clamp(view.end + by, view.start + least, duration) };
  return clampView({ start: view.start + by, end: view.end + by }, duration);
}

export function timeToX(time: number, view: Span, width: number): number {
  return ((time - view.start) / lengthOf(view)) * width;
}

export function xToTime(x: number, view: Span, width: number): number {
  return view.start + (clamp(x, 0, width) / Math.max(1, width)) * lengthOf(view);
}

export const handleWidth = 14;

export interface KeptBox { left: number; right: number; hasLeft: boolean; hasRight: boolean }

/**
 * Where the box round the kept part is drawn, in pixels. An end outside the view has no handle and the box
 * runs off that side. A part too short for two handles pushes them apart, so both can still be taken hold of.
 */
export function keptBox(kept: Span, view: Span, width: number): KeptBox {
  const low = timeToX(Math.min(kept.start, kept.end), view, width);
  const high = timeToX(Math.max(kept.start, kept.end), view, width);
  const slack = 0.5;
  const hasLeft = low >= -slack && low <= width + slack;
  const hasRight = high >= -slack && high <= width + slack;
  let left = hasLeft ? low : low < 0 ? -handleWidth : width + handleWidth;
  let right = hasRight ? high : high < 0 ? -handleWidth : width + handleWidth;
  const least = handleWidth * 2;
  if (hasLeft && hasRight && right - left < least) {
    left = clamp((left + right - least) / 2, 0, Math.max(0, width - least));
    right = left + least;
  }
  return { left, right, hasLeft, hasRight };
}

/** Equal pieces of the view, fixed to the file and not to the screen, so moving along slides them. */
export interface Slot { index: number; left: number; time: number }

export function slotsFor(view: Span, width: number, slotWidth: number, duration: number): Slot[] {
  if (width <= 0 || duration <= 0) return [];
  const length = (slotWidth / width) * lengthOf(view);
  const first = Math.floor(view.start / length + 1e-6);
  const slots: Slot[] = [];
  for (let index = first; index * length < Math.min(view.end, duration) - 1e-6; index++) {
    slots.push({ index, left: timeToX(index * length, view, width), time: Math.min((index + 0.5) * length, duration) });
  }
  return slots;
}

/** The part of the file a run of slots covers. */
export function spanOfSlots(slots: readonly Slot[], view: Span, width: number, slotWidth: number, duration: number): Span {
  const length = (slotWidth / width) * lengthOf(view);
  const last = slots[slots.length - 1];
  return { start: (slots[0]?.index ?? 0) * length, end: Math.min(duration, ((last?.index ?? 0) + 1) * length) };
}

export interface Frame {
  time: number;
  source: string;
  /** Seconds each picture stood for when it was asked for. Far apart, it may come from a little earlier than its time. */
  span: number;
  /** From the view of the whole file, which every closer look starts from. */
  whole?: boolean;
}

/** Adds a frame to a list sorted by time. Over the limit, the one furthest from it goes, but never one of the whole file. */
export function addFrame(frames: readonly Frame[], frame: Frame, limit = 400): Frame[] {
  const next = frames.filter(({ time }) => time !== frame.time);
  const after = next.findIndex(({ time }) => time > frame.time);
  next.splice(after < 0 ? next.length : after, 0, frame);
  if (next.length <= limit) return next;
  const distance = ({ time, whole }: Frame) => (whole ? -1 : Math.abs(time - frame.time));
  const furthest = next.reduce((far, each) => (distance(each) > distance(far) ? each : far));
  return distance(furthest) > 0 ? next.filter((each) => each !== furthest) : next;
}

/** Whether a slot has a picture of its own already, from this view or one as close. */
export function hasFrame(frames: readonly Frame[], time: number, length: number): boolean {
  return frames.some((frame) => frame.span <= length * 1.01 && Math.abs(frame.time - time) <= length / 4);
}

/** 0 to count - 1, spread over all of it first and then filling in between. */
export function coarseFirst(count: number): number[] {
  const order = new Set<number>();
  for (let step = 2 ** Math.ceil(Math.log2(Math.max(1, count))); step >= 1; step /= 2) {
    for (let index = 0; index < count; index += step) order.add(index);
  }
  return [...order];
}

/** Position of the frame closest to a time in a list sorted by time, or -1. */
export function nearestFrame(frames: readonly Frame[], time: number): number {
  let low = 0;
  let high = frames.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (frames[middle]!.time < time) low = middle + 1;
    else high = middle;
  }
  if (low === 0) return frames.length ? 0 : -1;
  if (low === frames.length) return low - 1;
  return time - frames[low - 1]!.time <= frames[low]!.time - time ? low - 1 : low;
}

/** What has been loaded for the timeline: the whole file, which is always kept, and the newest closer looks. */
export interface Loaded<T> { whole?: T; close: T[] }

export function addLoaded<T>(known: Loaded<T>, part: T, isWhole: boolean, limit = 10): Loaded<T> {
  return isWhole ? { ...known, whole: part } : { ...known, close: [...known.close, part].slice(-limit) };
}

export function allLoaded<T>({ whole, close }: Loaded<T>): T[] { return whole === undefined ? close : [whole, ...close]; }

export interface WavePart extends Span { peaks: number[] }

/** Loudest point between two times, read from the finest part that covers them. */
export function peakBetween(parts: readonly WavePart[], start: number, end: number): number {
  const middle = (start + end) / 2;
  let best: WavePart | undefined;
  for (const part of parts) {
    if (!part.peaks.length || middle < part.start || middle > part.end) continue;
    if (!best || lengthOf(part) / part.peaks.length < lengthOf(best) / best.peaks.length) best = part;
  }
  if (!best) return 0;
  const count = best.peaks.length;
  const at = (time: number) => ((time - best.start) / lengthOf(best)) * count;
  // The small nudges keep a slot that lines up with a peak from also reading its neighbours.
  const from = clamp(Math.floor(at(start) + 0.01), 0, count - 1);
  const to = clamp(Math.ceil(at(end) - 0.01), from + 1, count);
  let peak = 0;
  for (let index = from; index < to; index++) peak = Math.max(peak, best.peaks[index]!);
  return peak;
}
