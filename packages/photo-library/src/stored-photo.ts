import { z } from "zod";
import { flagSchema, isRawFile, recipeSchema, upgradeCrop, type Photo, type Recipe } from "@lumacast/photo-model";

// Photos as they are on disk. Snapshot, journal and trash all read through
// `readPhoto`, so there is one place that knows how older data looked.

export const idSchema = z.string().min(1).max(100);

const lightSchema = z.object({
  exposure: z.number(), contrast: z.number(), highlights: z.number(), shadows: z.number(), whites: z.number(), blacks: z.number(), vibrance: z.number(),
});
/** Refuses NaN and infinity, which JSON would turn into null. */
export const measuresSchema = z.object({
  sharpness: z.number(),
  brightness: z.number(),
  blackShare: z.number(),
  whiteShare: z.number(),
  faces: z.array(z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number(), confidence: z.number(), sharpness: z.number() })),
  tilt: z.number().nullable(),
  fingerprint: z.string(),
});
const photoSchema = z.object({
  id: idSchema,
  path: z.string(),
  name: z.string(),
  folder: z.string(),
  width: z.number().positive(),
  height: z.number().positive(),
  format: z.string(),
  size: z.number().nonnegative(),
  metadata: z.record(z.string(), z.string()).optional(),
  importedAt: z.string(),
  modifiedAt: z.string(),
  capturedAt: z.string().nullable(),
  /** Empty in catalogs from before shoots, until `adoptShoots`. */
  shootId: z.string(),
  rating: z.number().int().min(0).max(5),
  flag: flagSchema.nullable(),
  missing: z.boolean().optional(),
  // These can be found again, so they never stand in the way of a photo.
  measures: measuresSchema.optional().catch(undefined),
  autoLight: lightSchema.optional().catch(undefined),
  recipe: recipeSchema,
  revision: z.number().int().nonnegative(),
});

type Raw = Record<string, unknown>;

/** Earlier versions took the clock of a camera's RAW file for local time and stored that moment. Now it is stored as the camera showed it. */
function cameraClock(iso: string): string {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? iso : new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate(), t.getHours(), t.getMinutes(), t.getSeconds())).toISOString();
}

/** Reads a stored photo of any age. Older ones had `favorite`, no capture time or shoot, another recipe, and their undo steps (dropped). */
export function readPhoto(value: unknown): Photo {
  const { favorite, ...raw } = z.record(z.string(), z.unknown()).parse(value);
  let captured = (raw.metadata as Raw | undefined)?.Captured;
  if (typeof captured === "string" && !("capturedAt" in raw) && isRawFile(String(raw.path))) {
    captured = cameraClock(captured);
    raw.metadata = { ...(raw.metadata as Raw), Captured: captured };
  }
  return Object.freeze(photoSchema.parse({
    shootId: "",
    capturedAt: typeof captured === "string" ? captured : null,
    ...raw,
    flag: favorite === undefined ? (raw.flag ?? null) : favorite ? "pick" : null,
    recipe: upgradeCrop(raw.recipe, { width: Number(raw.width), height: Number(raw.height) }),
  }));
}

export const same = (a: unknown, b: unknown) =>
  a === b || (typeof a === "object" && typeof b === "object" && a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));

/** The fields of `to` that differ from `from`. */
export function recipeChanges(from: Recipe, to: Recipe): Partial<Recipe> {
  return Object.fromEntries((Object.keys(to) as (keyof Recipe)[]).filter((key) => !same(from[key], to[key])).map((key) => [key, to[key]]));
}

/** A changed photo in the journal: only what changed. Older journals put the whole recipe in `set`. */
export const photoPatchSchema = z.object({
  id: idSchema,
  /** Only a whole photo has one. */
  path: z.undefined().optional(),
  set: z.record(z.string(), z.unknown()).optional(),
  unset: z.array(z.string()).optional(),
  recipe: z.record(z.string(), z.unknown()).optional(),
});
export type PhotoPatch = z.infer<typeof photoPatchSchema>;

export function diffPhoto(prev: Photo, next: Photo): PhotoPatch | undefined {
  const { recipe: before, ...a } = prev, { recipe: after, ...b } = next;
  const set: Raw = {}, unset: string[] = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const value = (b as Raw)[key];
    if (same((a as Raw)[key], value)) continue;
    if (value === undefined) unset.push(key);
    else set[key] = value;
  }
  const recipe = recipeChanges(before, after);
  const patch: PhotoPatch = {
    id: next.id,
    ...(Object.keys(set).length && { set }),
    ...(unset.length && { unset }),
    ...(Object.keys(recipe).length && { recipe }),
  };
  return Object.keys(patch).length > 1 ? patch : undefined;
}

/** Throws when the result is not a valid photo. */
export function applyPhotoPatch(prev: Photo, patch: PhotoPatch): Photo {
  const next: Raw = { ...prev, ...patch.set };
  // Only earlier versions changed the metadata of a photo, so its time is in their form.
  if (patch.set?.metadata && !("capturedAt" in patch.set)) delete next.capturedAt;
  if (patch.recipe) next.recipe = { ...prev.recipe, ...patch.recipe };
  for (const key of patch.unset ?? []) delete next[key];
  return readPhoto(next);
}
