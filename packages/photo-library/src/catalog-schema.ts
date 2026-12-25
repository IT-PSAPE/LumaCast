import { z } from "zod";
import { autoSettingsSchema, MAX_PHOTO_BATCH_SIZE, patchSchema, type Photo, type Shoot } from "@lumacast/photo-model";
import { idSchema, photoPatchSchema, readPhoto } from "./stored-photo.js";

/** Shoots carried notes for an assistant until the chat came. */
const withoutNotes = (auto: unknown) => {
  if (typeof auto !== "object" || auto === null) return auto;
  const { notes: _notes, ...settings } = auto as Record<string, unknown>;
  return settings;
};

export { idSchema };
export const activitySchema = z
  .object({ id: idSchema, time: z.string().datetime(), source: z.string(), action: z.string() })
  .strict();
export const editSchema = z
  .array(z.object({ id: idSchema, expectedRevision: z.number().int().nonnegative(), patch: patchSchema }).strict())
  .min(1)
  .max(MAX_PHOTO_BATCH_SIZE);
export const shootNameSchema = z.string().trim().min(1).max(120);
export const shootSchema: z.ZodType<Shoot> = z.object({
  id: idSchema,
  name: z.string(),
  createdAt: z.string(),
  auto: z.preprocess(withoutNotes, autoSettingsSchema),
  folder: z.string().optional(),
});
/** An import that is not over yet, so that it can go on after a restart. */
const importNoteSchema = z.object({
  id: idSchema,
  /** The files and folders it was given. */
  paths: z.array(z.string()).min(1),
  folder: z.string(),
  name: z.string().optional(),
  shootId: idSchema.nullable(),
  /** The person chose that shoot, so it holds whatever the files turn out to be. */
  chosen: z.boolean().optional(),
  /** Those of the paths that are on a memory card: their photos are copied. */
  cards: z.array(z.string()).optional(),
  /** It stopped because there was no room for the copies. */
  diskFull: z.boolean().optional(),
  startedAt: z.string(),
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type ImportNote = z.output<typeof importNoteSchema>;
export const importNotesSchema = z.array(importNoteSchema);
export const storedPhotoSchema = z.unknown().transform((value, ctx): Photo => {
  try {
    return readPhoto(value);
  } catch (error) {
    ctx.addIssue({ code: "custom", message: (error as Error).message });
    return z.NEVER;
  }
});

/**
 * Persistence is a snapshot (`catalog.json`) plus an append-only journal
 * (`catalog.json.journal`). A mutation appends one line holding only what it
 * changed; the snapshot is rewritten ("checkpoint") when the journal grows
 * past a bound and on close. Each snapshot carries an epoch and only journal
 * lines of that epoch are replayed, so a crash between writing a snapshot and
 * discarding the journal can never double-apply edits.
 *
 * `up` holds a whole photo for one the catalog did not have (import, Undo of a
 * removal) and a patch for one it did.
 */
export const journalEntrySchema = z.object({
  e: z.string(),
  /** Absent for background work, which is not listed as activity. */
  a: activitySchema.optional(),
  up: z.array(z.union([storedPhotoSchema, photoPatchSchema])),
  rm: z.array(idSchema),
  /** All shoots, when they changed. There are few. */
  shoots: z.array(shootSchema).optional(),
  /** All unfinished imports, when one came or went. */
  imports: importNotesSchema.optional(),
  /** How far one of them is. */
  read: z.array(importNoteSchema.pick({ id: true, shootId: true, done: true, total: true, cards: true, diskFull: true })).optional(),
});
export type JournalEntry = z.output<typeof journalEntrySchema>;

/** Removed photos kept for "Recently removed", persisted beside the catalog. */
export const trashFileSchema = z.object({
  version: z.literal(1),
  batches: z.array(
    z.object({
      id: idSchema,
      removedAt: z.string().datetime(),
      entries: z.array(z.object({ photo: storedPhotoSchema })),
      /** The shoots these photos were in. */
      shoots: z.array(shootSchema).default([]),
    }),
  ),
});
