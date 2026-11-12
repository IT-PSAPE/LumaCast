import type { Photo, Recipe } from "@lumacast/photo-model";
import { photoSchema, type ArrayDelta, type PhotoPatch } from "./catalog-schema.js";

const RECIPE_FIELDS = new Set(["id", "history", "future"]);
const MAX_DROP = 4;

const key = (recipe: Recipe) => JSON.stringify(recipe);
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Describes `next` as a slice of `prev` plus appended recipes (pushes, pops, the 100-deep cap, clears). */
export function diffRecipes(prev: readonly Recipe[], next: readonly Recipe[]): ArrayDelta | undefined {
  const a = prev.map(key);
  const b = next.map(key);
  if (a.length === b.length && a.every((value, index) => value === b[index])) return undefined;
  let best: ArrayDelta | undefined;
  for (let drop = 0; drop <= Math.min(MAX_DROP, a.length); drop++) {
    let keep = 0;
    while (keep < b.length && drop + keep < a.length && a[drop + keep] === b[keep]) keep++;
    const add = next.slice(keep);
    if (!best || add.length < best.add.length) best = { drop, keep, add: [...add] };
  }
  return best;
}

export function applyRecipes(prev: readonly Recipe[], delta: ArrayDelta): Recipe[] {
  if (delta.drop + delta.keep > prev.length) throw new Error("Journal array delta does not fit its base");
  return [...prev.slice(delta.drop, delta.drop + delta.keep), ...delta.add];
}

/** The fields of `next` that differ from `prev`, or undefined when nothing changed. */
export function diffPhoto(prev: Photo, next: Photo): PhotoPatch | undefined {
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  const prevRecord: Record<string, unknown> = { ...prev };
  const nextRecord: Record<string, unknown> = { ...next };
  for (const field of new Set([...Object.keys(prevRecord), ...Object.keys(nextRecord)])) {
    if (RECIPE_FIELDS.has(field)) continue;
    if (!(field in nextRecord) || nextRecord[field] === undefined) {
      if (field in prevRecord && prevRecord[field] !== undefined) unset.push(field);
    } else if (!same(prevRecord[field], nextRecord[field])) set[field] = nextRecord[field];
  }
  const h = diffRecipes(prev.history, next.history);
  const f = diffRecipes(prev.future, next.future);
  if (!Object.keys(set).length && !unset.length && !h && !f) return undefined;
  return {
    id: next.id,
    ...(Object.keys(set).length ? { set } : {}),
    ...(unset.length ? { unset } : {}),
    ...(h ? { h } : {}),
    ...(f ? { f } : {}),
  };
}

/** Applies a journaled patch to the committed photo; throws when the result is not a valid photo. */
export function applyPhotoPatch(prev: Photo, patch: PhotoPatch): Photo {
  const next: Record<string, unknown> = { ...prev, ...patch.set };
  for (const field of patch.unset ?? []) delete next[field];
  if (patch.h) next.history = applyRecipes(prev.history, patch.h);
  if (patch.f) next.future = applyRecipes(prev.future, patch.f);
  return photoSchema.parse(next);
}
