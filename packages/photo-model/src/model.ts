import { z } from "zod";
import { lensProfileSchema } from "./lens-profile.js";

export const MAX_PHOTO_BATCH_SIZE = 10_000;

export const adjustmentControls = [
  ["exposure", "Exposure", -5, 5, 0.05, "Light"],
  ["brightness", "Brightness", -100, 100, 1, "Light"],
  ["contrast", "Contrast", -100, 100, 1, "Light"],
  ["highlights", "Highlights", -100, 100, 1, "Light"],
  ["shadows", "Shadows", -100, 100, 1, "Light"],
  ["whites", "Whites", -100, 100, 1, "Light"],
  ["blacks", "Blacks", -100, 100, 1, "Light"],
  ["temperature", "Temperature", -100, 100, 1, "Color"],
  ["tint", "Tint", -100, 100, 1, "Color"],
  ["hue", "Hue", -180, 180, 1, "Color"],
  ["saturation", "Saturation", -100, 100, 1, "Color"],
  ["vibrance", "Vibrance", -100, 100, 1, "Color"],
  ["noiseLuminance", "Luminance noise", 0, 100, 1, "Detail"],
  ["noiseColor", "Color noise", 0, 100, 1, "Detail"],
  ["lensDistortion", "Distortion", -100, 100, 1, "Lens correction"],
  ["lensVignette", "Corner illumination", 0, 100, 1, "Lens correction"],
  ["lensRed", "Red / cyan fringe", -100, 100, 1, "Lens correction"],
  ["lensBlue", "Blue / yellow fringe", -100, 100, 1, "Lens correction"],
  ["sharpening", "Sharpening", 0, 100, 1, "Detail"],
  ["vignette", "Vignette", 0, 100, 1, "Detail"],
] as const;
const signed = z.number().finite().min(-100).max(100);
export const cropSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().positive().max(1),
    height: z.number().positive().max(1),
  })
  .strict()
  .refine(
    (c) => c.x + c.width <= 1.000001 && c.y + c.height <= 1.000001,
    "Crop must fit inside image",
  );
export const recipeSchema = z
  .object({
    exposure: z.number().finite().min(-5).max(5).default(0),
    brightness: signed.default(0),
    contrast: signed.default(0),
    highlights: signed.default(0),
    shadows: signed.default(0),
    whites: signed.default(0),
    blacks: signed.default(0),
    temperature: signed.default(0),
    tint: signed.default(0),
    hue: z.number().finite().min(-180).max(180).default(0),
    saturation: signed.default(0),
    vibrance: signed.default(0),
    noiseLuminance: z.number().min(0).max(100).default(0),
    noiseColor: z.number().min(0).max(100).default(0),
    lensProfile: lensProfileSchema.nullable().default(null),
    lensDistortion: signed.default(0),
    lensVignette: z.number().min(0).max(100).default(0),
    lensRed: signed.default(0),
    lensBlue: signed.default(0),
    sharpening: z.number().min(0).max(100).default(0),
    vignette: z.number().min(0).max(100).default(0),
    rotation: z.number().int().min(0).max(3).default(0),
    straighten: z.number().min(-45).max(45).default(0),
    flipX: z.boolean().default(false),
    flipY: z.boolean().default(false),
    crop: cropSchema.nullable().default(null),
  })
  .strict();
// Remove field defaults before making a patch: Zod v4 applies defaults inside optional fields.
type PatchShape = {
  [K in keyof typeof recipeSchema.shape]: z.ZodOptional<
    ReturnType<(typeof recipeSchema.shape)[K]["removeDefault"]>
  >;
};
const patchShape = Object.fromEntries(
  Object.entries(recipeSchema.shape).map(([key, value]) => [
    key,
    value.removeDefault().optional(),
  ]),
) as PatchShape;
export const patchSchema = z.object(patchShape).strict();
export const metadataPatchSchema = z
  .object({
    rating: z.number().int().min(0).max(5).optional(),
    favorite: z.boolean().optional(),
  })
  .strict();
export type Recipe = z.infer<typeof recipeSchema>;
export type MetadataPatch = z.infer<typeof metadataPatchSchema>;
export const neutralRecipe = (): Recipe => recipeSchema.parse({});
export type AdjustmentKey = (typeof adjustmentControls)[number][0];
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
  rating: number;
  favorite: boolean;
  missing?: boolean;
  recipe: Recipe;
  revision: number;
  history: Recipe[];
  future: Recipe[];
};
export type EditRequest = {
  id: string;
  expectedRevision: number;
  patch: Partial<Recipe>;
};
export type ExportOptions = {
  ids: string[];
  directory: string;
  format: "jpeg" | "png" | "webp";
  quality: number;
  maxDimension?: number;
  suffix: string;
};
export type ExportJob = {
  id: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  total: number;
  done: number;
  outputs: string[];
  errors: { id: string; message: string }[];
  createdAt: string;
};
export type Activity = {
  id: string;
  time: string;
  source: string;
  action: string;
};
export type AppState = {
  photos: Photo[];
  selection: string[];
  jobs: ExportJob[];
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
  selection: string[];
  jobs: ExportJob[];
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
export type AgentSettings = {
  enabled: boolean;
  roots: string[];
  endpoint?: string;
  configPath: string;
  clientConfig: string;
};
export type RenderOptions = {
  /** Screen previews may use a bounded, downsampled source cache. Exports never do. */
  preview?: boolean;
  maxDimension?: number;
  format?: "jpeg" | "png" | "webp";
  quality?: number;
};

/** The recipe fields that change the image geometry; changing one invalidates the crop. */
export const geometryFields = [
  "rotation",
  "straighten",
  "flipX",
  "flipY",
  "lensProfile",
  "lensDistortion",
  "lensRed",
  "lensBlue",
] as const satisfies readonly (keyof Recipe)[];

/** Stable identity of the geometry fields; equal keys mean equal geometry. */
export function geometryKey(recipe: Recipe | undefined): string {
  if (!recipe) return "";
  return geometryFields.map((field) => JSON.stringify(recipe[field])).join("|");
}

/** Whether applying `patch` to `recipe` changes any geometry field. */
export function geometryChanged(patch: Partial<Recipe>, recipe: Recipe): boolean {
  return geometryFields.some(
    (field) => field in patch && JSON.stringify(patch[field]) !== JSON.stringify(recipe[field]),
  );
}
