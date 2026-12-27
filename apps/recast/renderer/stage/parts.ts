import type { Part } from '@lumacast/media-model';
import type { FileEdit } from '../../shared/api';
import { PART_LIMIT, partsOfEdit } from '../../shared/parts';
import { moveEdge, trimEdit, trimOf, type TrimEdge } from './trim';
import { clamp, frameLength, type Span } from './view';

/** Times closer than this are the same place. */
const same = 1e-4;

/** A stretch of the timeline: a part that is kept, or one that is left out. `index` counts within its own sort. */
export interface Section extends Span { kept: boolean; index: number }

/** Where two sections meet, the one that is meant. */
export type Side = 'before' | 'after';

export function shownParts(edit: FileEdit, duration: number): Part[] {
  return edit.cuts?.length ? partsOfEdit(edit, duration) : [trimOf(edit, duration)];
}

export function partsEdit(parts: readonly Span[], duration: number): Pick<FileEdit, 'start' | 'end' | 'cuts'> {
  const cuts = parts.slice(1).map(({ start }, index) => ({ start: parts[index]!.end, end: start }));
  return { ...trimEdit({ start: parts[0]!.start, end: parts.at(-1)!.end }, duration), cuts: cuts.length ? cuts : undefined };
}

/** The shortest part: one picture. */
export function leastPart(framesPerSecond?: number): number { return Math.max(frameLength, framesPerSecond ? 1 / framesPerSecond : 0); }

export function sectionsOf(parts: readonly Span[], duration: number): Section[] {
  const sections: Section[] = [];
  let gaps = 0;
  let reached = 0;
  const gapTo = (start: number) => { if (start - reached > same) sections.push({ start: reached, end: start, kept: false, index: gaps++ }); };
  for (const [index, { start, end }] of parts.entries()) {
    gapTo(start);
    sections.push({ start, end, kept: true, index });
    reached = end;
  }
  gapTo(duration);
  return sections;
}

/** Place in the list of the section a time is in. */
export function sectionAt(sections: readonly Section[], time: number, side: Side): number {
  const here = sections.flatMap(({ start, end }, index) => time >= start - same && time <= end + same ? [index] : []);
  return (side === 'before' ? here[0] : here.at(-1)) ?? 0;
}

function swap(parts: readonly Span[], from: number, count: number, ...by: Span[]): Span[] {
  return [...parts.slice(0, from), ...by, ...parts.slice(from + count)];
}

/** Divides the part a time is in. Null too close to an end of it, where nothing is kept, and when there are enough parts. */
export function splitAt(parts: readonly Span[], time: number, least: number): Span[] | null {
  const index = parts.findIndex(({ start, end }) => time - start >= least - same && end - time >= least - same);
  if (index < 0 || parts.length >= PART_LIMIT) return null;
  const { start, end } = parts[index]!;
  return swap(parts, index, 1, { start, end: time }, { start: time, end });
}

/** Takes away the split at a time. Null when there is none. */
export function unsplitAt(parts: readonly Span[], time: number): Span[] | null {
  const index = parts.findIndex(({ end }, place) => Math.abs(end - time) < same && parts[place + 1] && parts[place + 1]!.start - end < same);
  return index < 0 ? null : swap(parts, index, 2, { start: parts[index]!.start, end: parts[index + 1]!.end });
}

export function removePart(parts: readonly Span[], index: number): Span[] | null {
  return parts.length > 1 && parts[index] ? swap(parts, index, 1) : null;
}

/** Keeps a stretch that was left out, as a part of its own, so putting back undoes removing. */
export function putBack(parts: readonly Span[], { start, end }: Span): Span[] | null {
  if (parts.length >= PART_LIMIT) return null;
  const before = parts.findIndex((part) => part.start >= end - same);
  return swap(parts, before < 0 ? parts.length : before, 0, { start, end });
}

/** Moves one end of one part, as far as the part next to it. */
export function movePart(parts: readonly Span[], index: number, edge: TrimEdge, time: number, duration: number, least: number): Span[] {
  const part = parts[index]!;
  if (parts.length === 1) return [moveEdge(part, edge, time, duration)];
  const moved = edge === 'start' ? { start: clamp(time, parts[index - 1]?.end ?? 0, Math.max(part.start, part.end - least)), end: part.end }
    : { start: part.start, end: clamp(time, Math.min(part.end, part.start + least), parts[index + 1]?.start ?? duration) };
  return swap(parts, index, 1, moved);
}

/** An end as it was typed. It stops at the part next to it, but may be on the wrong side of its own part until the other end is put right. */
export function typeEdge(parts: readonly Span[], index: number, edge: TrimEdge, time: number, duration: number): Span[] {
  return swap(parts, index, 1, { ...parts[index]!, [edge]: clamp(time, parts[index - 1]?.end ?? 0, parts[index + 1]?.start ?? duration) });
}

/** The part whose start or end is set from the playhead: the one it is in, or the nearest across what is left out. */
export function partToSet(parts: readonly Span[], edge: TrimEdge, time: number): number | null {
  if (parts.length === 1) return 0;
  const index = edge === 'start' ? parts.findIndex(({ end }) => end > time + same) : parts.filter(({ start }) => start < time - same).length - 1;
  return index < 0 ? null : index;
}

/** The next edge of a part in one direction, for jumping between them. */
export function nextEdge(parts: readonly Span[], time: number, direction: 1 | -1): number | null {
  const edges = parts.flatMap(({ start, end }) => [start, end]);
  return (direction > 0 ? edges.find((edge) => edge > time + same) : edges.filter((edge) => edge < time - same).at(-1)) ?? null;
}

/** Where playing goes on from a time: right there, at the next part, or null after the last. */
export function playOn(parts: readonly Span[], time: number): number | null {
  const next = parts.find(({ end }) => time < end);
  return next ? Math.max(time, next.start) : null;
}

/** Where playing starts. From the end it starts over. */
export function playStart(parts: readonly Span[], time: number): number {
  return playOn(parts, time + frameLength) === null ? parts[0]!.start : playOn(parts, time)!;
}

/** The place of a moment in the result, and how long that is, for sound that fades. Parts kept apart each fade by themselves. */
export function placeInResult(parts: readonly Span[], time: number, separate: boolean): { time: number; kept: Span } {
  const length = (some: readonly Span[]) => some.reduce((sum, { start, end }) => sum + end - start, 0);
  const index = Math.max(0, parts.filter(({ start }) => time >= start).length - 1);
  const part = parts[index]!;
  if (separate) return { time, kept: part };
  return { time: length(parts.slice(0, index)) + Math.min(time, part.end) - part.start, kept: { start: 0, end: length(parts) } };
}
