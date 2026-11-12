import { z } from "zod";
import { MAX_PHOTO_BATCH_SIZE, patchSchema, recipeSchema } from "@lumacast/photo-model";

export const idSchema = z.string().min(1).max(100);
export const activitySchema = z
  .object({
    id: idSchema,
    time: z.string().datetime(),
    source: z.string(),
    action: z.string(),
  })
  .strict();
export const editSchema = z
  .array(
    z
      .object({
        id: idSchema,
        expectedRevision: z.number().int().nonnegative(),
        patch: patchSchema,
      })
      .strict(),
  )
  .min(1)
  .max(MAX_PHOTO_BATCH_SIZE);
export const photoSchema = z.object({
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
  rating: z.number().int().min(0).max(5),
  favorite: z.boolean(),
  missing: z.boolean().optional(),
  recipe: recipeSchema,
  revision: z.number().int().nonnegative(),
  history: z.array(recipeSchema),
  future: z.array(recipeSchema),
});

/** `history`/`future` of an updated photo: `old.slice(drop, drop + keep)` followed by `add`. */
export const arrayDeltaSchema = z.object({
  drop: z.number().int().nonnegative(),
  keep: z.number().int().nonnegative(),
  add: z.array(recipeSchema),
});
/**
 * An updated photo, journaled as the fields that changed rather than the whole
 * record (a record carries up to 200 history recipes).
 */
export const photoPatchSchema = z.object({
  id: idSchema,
  set: z.record(z.string(), z.unknown()).optional(),
  unset: z.array(z.string()).optional(),
  h: arrayDeltaSchema.optional(),
  f: arrayDeltaSchema.optional(),
});
export type ArrayDelta = z.infer<typeof arrayDeltaSchema>;
export type PhotoPatch = z.infer<typeof photoPatchSchema>;

/**
 * Persistence is a snapshot (`catalog.json`) plus an append-only journal
 * (`catalog.journal`). A mutation appends one line holding only what it
 * changed; the snapshot is rewritten ("checkpoint") when the journal grows
 * past a bound and on close. Each snapshot carries an epoch and only journal
 * lines of that epoch are replayed, so a crash between writing a snapshot and
 * discarding the journal can never double-apply edits.
 *
 * `up` holds a whole photo for one the catalog did not have (import, Undo of a
 * removal) and a patch for one it did. Lines written before patches existed
 * hold whole photos only and still replay.
 */
export const journalEntrySchema = z.object({
  e: z.string(),
  a: activitySchema,
  up: z.array(z.union([photoSchema, photoPatchSchema])),
  rm: z.array(idSchema),
  /** Restored photos' former catalog positions (Undo of a removal). */
  at: z.record(idSchema, z.number().int().nonnegative()).optional(),
});
export type JournalEntry = z.infer<typeof journalEntrySchema>;

/** Removed photos kept for Undo and "Recently removed", persisted beside the catalog. */
export const trashFileSchema = z.object({
  version: z.literal(1),
  batches: z.array(
    z.object({
      id: idSchema,
      removedAt: z.string().datetime(),
      entries: z.array(z.object({ photo: photoSchema, index: z.number().int().nonnegative() })),
    }),
  ),
});
export type TrashFile = z.infer<typeof trashFileSchema>;
