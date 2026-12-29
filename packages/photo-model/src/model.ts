import { z } from "zod";
import type { AutoSettings } from "./auto.js";
import type { AutoLight, PhotoMeasures } from "./analysis.js";
import type { ExportNaming } from "./export-names.js";
import { isRawFile } from "./formats.js";
import { startingRecipe, type Recipe } from "./recipe.js";

export const MAX_PHOTO_BATCH_SIZE = 10_000;

export const flagSchema = z.enum(["pick", "reject"]);
export type Flag = z.infer<typeof flagSchema>;
export const metadataPatchSchema = z
  .object({
    rating: z.number().int().min(0).max(5).optional(),
    flag: flagSchema.nullable().optional(),
  })
  .strict();
export type MetadataPatch = z.infer<typeof metadataPatchSchema>;

/** Photos brought in together. The app shows one shoot at a time. */
export type Shoot = {
  id: string;
  name: string;
  createdAt: string;
  auto: AutoSettings;
  /** The folder it was imported from, unless that was a memory card. What is added there later belongs to it. */
  folder?: string | undefined;
};

export type ImageInfo = {
  width: number;
  height: number;
  format: string;
  size: number;
  metadata?: Record<string, string>;
};
export type Photo = ImageInfo & {
  id: string;
  path: string;
  name: string;
  folder: string;
  importedAt: string;
  modifiedAt: string;
  /** When the camera took it, or null when the file does not say. */
  capturedAt: string | null;
  shootId: string;
  rating: number;
  flag: Flag | null;
  /** The original is not where it was. The app leaves the photo out until it returns; nothing is ever deleted for it. */
  missing?: boolean;
  /** Filled in the background after import. */
  measures?: PhotoMeasures;
  /** The light Auto last gave it, to tell Auto's work from a person's. */
  autoLight?: AutoLight;
  recipe: Recipe;
  revision: number;
};
export type EditRequest = {
  id: string;
  expectedRevision: number;
  patch: Partial<Recipe>;
};
/** An export that would be larger than its original gets a lower quality, down to this one: further down it shows. */
export const LEAST_EXPORT_QUALITY = 80;
export type ExportOptions = {
  ids: string[];
  directory: string;
  format: "jpeg" | "png" | "webp";
  /** The most wanted: JPEG and WebP use less where the file would otherwise be larger than the original. */
  quality: number;
  maxDimension?: number;
  /** A little sharpness for the finished size, for pictures made smaller. */
  sharpen: boolean;
  /** The photo's own name, unless said otherwise. */
  naming?: Partial<ExportNaming>;
};
/** Auto at work on a batch of photos, or the last one that finished. */
export type AutoJob = {
  id: string;
  status: "running" | "completed" | "cancelled";
  /** First the picks are chosen, if at all: that takes the measures of every photo. */
  phase: "choosing" | "editing";
  /** Photos looked at for choosing the picks. */
  measured: number;
  total: number;
  done: number;
  picked: number;
  rejected: number;
  edited: number;
  /** Left uncropped although cropping was asked for: no clear people, or the shape cannot hold them all. */
  skipped: number;
  failed: number;
};
/** An import that is at work or in the queue, or one that stopped before its end: the app was closed, or its source went away. */
export type ImportJob = {
  id: string;
  /** Where its photos go; null until the first one is in. */
  shootId: string | null;
  /** Where it reads from. */
  folder: string;
  done: number;
  /** 0 until the folders are read. */
  total: number;
  running: boolean;
  /** Its photos come from a memory card and are copied; `done` counts the ones that are safe. */
  copying?: true;
  /** It stopped because there was no room for the copies. */
  diskFull?: true;
};
/** What Undo or Redo would do next, or null. `step` names the one Undo would take back; it stays the same while a gesture is joined to it. */
export type UndoState = { undo: string | null; redo: string | null; step: string | null };
export type ExportJob = {
  id: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  total: number;
  done: number;
  outputs: string[];
  errors: { id: string; message: string }[];
  createdAt: string;
  /** What is in `errors` can be tried again. Not once it was, nor when the export was cancelled. */
  canRetry?: true;
};
export type Activity = {
  id: string;
  time: string;
  source: string;
  action: string;
};
export type AppState = {
  shoots: Shoot[];
  photos: Photo[];
  selection: string[];
  jobs: ExportJob[];
  auto: AutoJob | null;
  imports: ImportJob[];
  history: UndoState;
  activity: Activity[];
};
/**
 * What changed since a catalog `version`, so a client holding that version can
 * update its photos without re-reading the catalog. `full` carries the whole
 * state when the client has none or its version is no longer covered.
 */
export type AppDelta = {
  version: number;
  full: AppState | null;
  /** Photos added or changed since `since` (latest values). */
  upserts: Photo[];
  removed: string[];
  /** The full catalog order, present only when photos were added, removed or reordered. */
  order: string[] | null;
  /** Always whole: there are few. */
  shoots: Shoot[];
  selection: string[];
  jobs: ExportJob[];
  auto: AutoJob | null;
  imports: ImportJob[];
  history: UndoState;
  activity: Activity[];
};
/** A removal that can still be undone, newest batch first in listings. */
export type RemovedBatch = {
  id: string;
  /** ISO time of the removal. */
  removedAt: string;
  photoIds: string[];
  /** Names of the first few photos, for display. */
  names: string[];
};

/** The recipe a photo came with, and goes back to on Reset. The lens was found at import, so it stays. */
export const asArrived = (photo: Pick<Photo, "path" | "recipe">): Recipe => ({ ...startingRecipe(isRawFile(photo.path)), lensProfile: photo.recipe.lensProfile });
