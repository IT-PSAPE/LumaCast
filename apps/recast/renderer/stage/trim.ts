import type { FileEdit } from '../../shared/api';
import { clamp, frameLength, type Span } from './view';

export type TrimEdge = 'start' | 'end';

export function trimOf(edit: FileEdit, duration: number): Span {
  return { start: clamp(edit.start ?? 0, 0, duration), end: clamp(edit.end ?? duration, 0, duration) };
}

/** The ends of the file are left out of the edit, so an untouched file stays untouched. */
export function trimEdit({ start, end }: Span, duration: number): Pick<FileEdit, 'start' | 'end'> {
  return { start: start <= 0 ? undefined : start, end: end >= duration ? undefined : end };
}

export function isTrimValid({ start, end }: Span): boolean { return end > start; }

/** Moves one end. Dragging never crosses the other end, but an end already on the wrong side may move freely. */
export function moveEdge(trim: Span, edge: TrimEdge, time: number, duration: number): Span {
  const free = !isTrimValid(trim);
  return edge === 'start'
    ? { start: clamp(time, 0, free ? duration : Math.max(0, trim.end - frameLength)), end: trim.end }
    : { start: trim.start, end: clamp(time, free ? 0 : Math.min(duration, trim.start + frameLength), duration) };
}

/** Where playing starts: the playhead, or the start of the kept part when the playhead is outside it or at its end. */
export function playFrom(time: number, kept: Span): number {
  return time < kept.start || time >= kept.end - frameLength ? kept.start : time;
}

/** The new time for a key press on a handle or the playhead, or null when the key does nothing. */
export function timeForKey(key: string, shift: boolean, time: number, range: Span, framesPerSecond?: number): number | null {
  const step = shift ? 1 : framesPerSecond ? 1 / framesPerSecond : frameLength;
  if (key === 'ArrowLeft' || key === 'ArrowDown') return clamp(time - step, range.start, range.end);
  if (key === 'ArrowRight' || key === 'ArrowUp') return clamp(time + step, range.start, range.end);
  if (key === 'Home') return range.start;
  if (key === 'End') return range.end;
  return null;
}

export interface Loudness { gain?: number; fadeIn?: number; fadeOut?: number }

/** How loud the sound is at a moment, 1 being as recorded. Fades are counted in the result, after the speed change. */
export function loudnessAt(time: number, kept: Span, speed: number, { gain = 0, fadeIn = 0, fadeOut = 0 }: Loudness): number {
  const since = (time - kept.start) / speed;
  const left = (kept.end - time) / speed;
  const rise = fadeIn > 0 ? clamp(since / fadeIn, 0, 1) : 1;
  const fall = fadeOut > 0 ? clamp(left / fadeOut, 0, 1) : 1;
  return 10 ** (gain / 20) * rise * fall;
}

/** A time as it is read out: "1 hour 29 minutes 3.6 seconds". */
export function spokenTime(seconds: number): string {
  const tenths = Math.max(0, Math.round(seconds * 10));
  const hours = Math.floor(tenths / 36000);
  const minutes = Math.floor(tenths / 600) % 60;
  const rest = (tenths % 600) / 10;
  const part = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;
  return [
    hours ? part(hours, 'hour') : '',
    minutes ? part(minutes, 'minute') : '',
    rest || (!hours && !minutes) ? part(rest, 'second') : '',
  ].filter(Boolean).join(' ');
}
