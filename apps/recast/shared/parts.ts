import { keptDuration, partsOf, type Part, type Trim } from '@lumacast/media-model';
import type { FileEdit } from './api';

/** Each part takes a pass over the file to measure, so there is an end to how many are of use. */
export const PART_LIMIT = 20;

/** What the times of an edit keep. A split alone leaves nothing out, so it makes no difference here. */
export function trimOfEdit({ start, end, cuts }: FileEdit): Trim {
  const gaps = cuts?.filter((cut) => cut.end > cut.start);
  return { start: start ?? 0, end, ...(gaps?.length ? { cuts: gaps } : {}) };
}

/** The parts a file is divided in, also where they touch. */
export function partsOfEdit({ start, end, cuts }: FileEdit, duration: number): Part[] {
  return partsOf({ start: start ?? 0, end, cuts }, duration);
}

/** The parts that each become a file of their own, or none when everything goes in one. */
export function separateParts(edit: FileEdit, duration: number): Part[] {
  const parts = edit.separate ? partsOfEdit(edit, duration) : [];
  return parts.length > 1 ? parts : [];
}

/** Nothing is left out, but every part is encoded by itself, so the picture cannot go across as it is. */
export function splitApart(edit: FileEdit): boolean { return !!edit.separate && !!edit.cuts?.length && !trimOfEdit(edit).cuts; }

/** Results one file makes. */
export function resultCount(edit: FileEdit, duration = 0): number { return Math.max(1, separateParts(edit, duration).length); }

/** Seconds of the result, all parts together. */
export function secondsOfEdit(edit: FileEdit, duration: number): number { return keptDuration(trimOfEdit(edit), duration, edit.speed); }
