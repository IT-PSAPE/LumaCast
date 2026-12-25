import { z } from "zod";
import { lensProfileSchema } from "./lens-profile.js";

// Everything a photo's edit can hold. Values are what the person set; the
// engine reads the flattened form from `flattenRecipe`.

const signed = z.number().finite().min(-100).max(100);
const percent = z.number().finite().min(0).max(100);
const unit = z.number().finite().min(0).max(1);
/** A place on the photo: 0..1 across and down the upright, lens-corrected image, before any crop or rotation. Strokes may leave it. */
const place = z.number().finite().min(-1).max(2);
const placePair = z.tuple([place, place]);
/** A length as a share of the photo's longer edge, so circles stay circles. */
const reach = z.number().finite().positive().max(2);
const idText = z.string().min(1).max(64);

export const cropSchema = z
  .object({ x: unit, y: unit, width: z.number().positive().max(1), height: z.number().positive().max(1) })
  .strict()
  .refine((c) => c.x + c.width <= 1.000001 && c.y + c.height <= 1.000001, "Crop must fit inside image");
export type Crop = z.infer<typeof cropSchema>;

/** Tone curve points, both axes 0..1, left to right. Two points are a straight line. */
export const curveSchema = z
  .array(z.tuple([unit, unit]))
  .min(2)
  .max(16)
  .refine((points) => points.every((p, i) => i === 0 || p[0] > points[i - 1]![0]), "Curve points must run left to right");
export type Curve = z.infer<typeof curveSchema>;
export const curvesSchema = z
  .object({ rgb: curveSchema.nullable(), red: curveSchema.nullable(), green: curveSchema.nullable(), blue: curveSchema.nullable() })
  .strict();
export type Curves = z.infer<typeof curvesSchema>;

export const mixerColors = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"] as const;
export type MixerColor = (typeof mixerColors)[number];
const mixerBand = z.object({ hue: signed.default(0), saturation: signed.default(0), luminance: signed.default(0) }).strict();
export type MixerBand = z.infer<typeof mixerBand>;
export const mixerSchema = z.object(
  Object.fromEntries(mixerColors.map((color) => [color, mixerBand])) as Record<MixerColor, typeof mixerBand>,
).strict();
export type Mixer = z.infer<typeof mixerSchema>;

const gradeWheel = z.object({ hue: z.number().finite().min(0).max(360), saturation: percent, luminance: signed }).strict();
export type GradeWheel = z.infer<typeof gradeWheel>;
export const gradingSchema = z.object({ shadows: gradeWheel, midtones: gradeWheel, highlights: gradeWheel, balance: signed }).strict();
export type Grading = z.infer<typeof gradingSchema>;

export const lookRefSchema = z.object({ id: idText, amount: z.number().finite().min(0).max(100) }).strict();
export type LookRef = z.infer<typeof lookRefSchema>;

/** A repaired blemish: one point, or a stroke. `source` is where the replacement comes from, as an offset. The app saves the place the engine suggested, so every size shows the same repair; null leaves it to the engine. */
export const spotSchema = z
  .object({
    id: idText,
    mode: z.enum(["heal", "clone"]),
    points: z.array(placePair).min(1).max(400),
    radius: reach,
    feather: percent,
    opacity: percent,
    source: placePair.nullable(),
  })
  .strict();
export type Spot = z.infer<typeof spotSchema>;

export const brushStrokeSchema = z
  .object({ points: z.array(placePair).min(1).max(800), radius: reach, feather: percent, flow: percent, erase: z.boolean() })
  .strict();
export type BrushStroke = z.infer<typeof brushStrokeSchema>;

export const maskShapeSchema = z.discriminatedUnion("type", [
  /** Full effect at `from` and behind it, none at `to` and past it. */
  z.object({ type: z.literal("linear"), from: placePair, to: placePair }).strict(),
  /** Full effect inside. `angle` turns it clockwise, in degrees. */
  z.object({ type: z.literal("radial"), center: placePair, radiusX: reach, radiusY: reach, angle: z.number().finite().min(-180).max(180), feather: percent }).strict(),
  z.object({ type: z.literal("brush"), strokes: z.array(brushStrokeSchema).max(200) }).strict(),
  /** Full effect between `min` and `max` brightness (0..1 as displayed), fading over `feather`. */
  z.object({ type: z.literal("luminance"), min: unit, max: unit, feather: percent }).strict(),
]);
export type MaskShape = z.infer<typeof maskShapeSchema>;

export const maskControls = [
  ["exposure", "Exposure", -5, 5, 0.05],
  ["contrast", "Contrast", -100, 100, 1],
  ["highlights", "Highlights", -100, 100, 1],
  ["shadows", "Shadows", -100, 100, 1],
  ["whites", "Whites", -100, 100, 1],
  ["blacks", "Blacks", -100, 100, 1],
  ["temperature", "Temperature", -100, 100, 1],
  ["tint", "Tint", -100, 100, 1],
  ["saturation", "Saturation", -100, 100, 1],
  ["clarity", "Clarity", -100, 100, 1],
  ["dehaze", "Dehaze", -100, 100, 1],
  ["sharpening", "Sharpness", -100, 100, 1],
] as const;
export type MaskAdjustmentKey = (typeof maskControls)[number][0];
export const maskAdjustmentsSchema = z.object(
  Object.fromEntries(maskControls.map(([key, , min, max]) => [key, z.number().finite().min(min).max(max).default(0)])) as Record<
    MaskAdjustmentKey, z.ZodDefault<z.ZodNumber>
  >,
).strict();
export type MaskAdjustments = z.infer<typeof maskAdjustmentsSchema>;
export const maskSchema = z
  .object({
    id: idText,
    name: z.string().min(1).max(80),
    enabled: z.boolean(),
    invert: z.boolean(),
    /** Parts apply in order: each adds to or takes from what came before. The first one adds. One that is not `on` is skipped. */
    parts: z.array(z.object({ op: z.enum(["add", "subtract"]), on: z.boolean().default(true), shape: maskShapeSchema }).strict()).min(1).max(12),
    adjustments: maskAdjustmentsSchema,
  })
  .strict();
export type Mask = z.infer<typeof maskSchema>;

/** Sliders, in the order the panel shows them. */
export const adjustmentControls = [
  ["exposure", "Exposure", -5, 5, 0.05, "Light"],
  ["contrast", "Contrast", -100, 100, 1, "Light"],
  ["highlights", "Highlights", -100, 100, 1, "Light"],
  ["shadows", "Shadows", -100, 100, 1, "Light"],
  ["whites", "Whites", -100, 100, 1, "Light"],
  ["blacks", "Blacks", -100, 100, 1, "Light"],
  ["temperature", "Temperature", -100, 100, 1, "Color"],
  ["tint", "Tint", -100, 100, 1, "Color"],
  ["vibrance", "Vibrance", -100, 100, 1, "Color"],
  ["saturation", "Saturation", -100, 100, 1, "Color"],
  ["texture", "Texture", -100, 100, 1, "Effects"],
  ["clarity", "Clarity", -100, 100, 1, "Effects"],
  ["dehaze", "Dehaze", -100, 100, 1, "Effects"],
  ["vignette", "Vignette", -100, 100, 1, "Effects"],
  ["grain", "Grain", 0, 100, 1, "Effects"],
  ["sharpening", "Sharpening", 0, 100, 1, "Detail"],
  ["noiseLuminance", "Noise reduction", 0, 100, 1, "Detail"],
  ["noiseColor", "Color noise", 0, 100, 1, "Detail"],
  ["lensDistortion", "Distortion", -100, 100, 1, "Lens"],
  ["lensVignette", "Corner light", -100, 100, 1, "Lens"],
  ["defringe", "Color fringes", 0, 100, 1, "Lens"],
] as const;
export type AdjustmentKey = (typeof adjustmentControls)[number][0];

const recipeObject = z
  .object({
    exposure: z.number().finite().min(-5).max(5).default(0),
    contrast: signed.default(0),
    highlights: signed.default(0),
    shadows: signed.default(0),
    whites: signed.default(0),
    blacks: signed.default(0),
    /** Relative to how the camera (or the file) balanced the picture. Positive is warmer. */
    temperature: signed.default(0),
    /** Positive is more magenta, negative greener. */
    tint: signed.default(0),
    vibrance: signed.default(0),
    saturation: signed.default(0),
    monochrome: z.boolean().default(false),
    curves: curvesSchema.nullable().default(null),
    mixer: mixerSchema.nullable().default(null),
    grading: gradingSchema.nullable().default(null),
    look: lookRefSchema.nullable().default(null),
    texture: signed.default(0),
    clarity: signed.default(0),
    dehaze: signed.default(0),
    /** Negative darkens the corners of the cropped picture, positive lightens them. */
    vignette: signed.default(0),
    grain: percent.default(0),
    sharpening: percent.default(0),
    noiseLuminance: percent.default(0),
    noiseColor: percent.default(0),
    /** The calibration for this camera, lens and focal length. Kept with the edit so a database update cannot change it. */
    lensProfile: lensProfileSchema.nullable().default(null),
    lensProfileOn: z.boolean().default(true),
    lensDistortion: signed.default(0),
    lensVignette: signed.default(0),
    defringe: percent.default(0),
    /** Quarter turns clockwise. */
    rotation: z.number().int().min(0).max(3).default(0),
    flipX: z.boolean().default(false),
    flipY: z.boolean().default(false),
    /** Degrees clockwise. */
    straighten: z.number().finite().min(-45).max(45).default(0),
    perspectiveX: signed.default(0),
    perspectiveY: signed.default(0),
    /** In the turned frame (see geometry.ts). Null is the largest upright picture without empty corners. */
    crop: cropSchema.nullable().default(null),
    spots: z.array(spotSchema).max(300).default([]),
    masks: z.array(maskSchema).max(32).default([]),
  })
  .strict();

export type Recipe = z.infer<typeof recipeObject>;

/**
 * Edits saved before the native engine: `brightness` and `hue` had no lasting
 * place, `vignette` only darkened, and the crop was measured inside the
 * straightened picture. They keep their intent, not their exact pixels.
 * The crop of a straightened photo needs the photo's size: see `upgradeCrop`.
 */
function upgradeRecipe(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const old = value as Record<string, unknown>;
  if (!("brightness" in old) && !("hue" in old) && !("lensRed" in old) && !("lensBlue" in old)) return value;
  const { brightness, hue: _hue, lensRed: _red, lensBlue: _blue, vignette, straighten, flipX, flipY, ...rest } = old;
  const mirrored = Boolean(flipX) !== Boolean(flipY);
  const exposure = Number(rest.exposure ?? 0) + Number(brightness ?? 0) / 100;
  return {
    ...rest,
    exposure: Math.max(-5, Math.min(5, exposure)),
    vignette: -Math.abs(Number(vignette ?? 0)) || 0,
    straighten: (mirrored ? -1 : 1) * Number(straighten ?? 0) || 0,
    flipX: Boolean(flipX),
    flipY: Boolean(flipY),
  };
}

/**
 * Before the native engine a straightened photo's crop was measured inside the largest upright
 * picture. Call on the stored value, before `recipeSchema` reads it.
 */
export function upgradeCrop(stored: unknown, image: { width: number; height: number }): unknown {
  if (typeof stored !== "object" || stored === null || !("brightness" in stored)) return stored;
  const old = stored as { straighten?: number; rotation?: number; crop?: Crop | null };
  if (!old.straighten || !old.crop) return stored;
  const [w, h] = (old.rotation ?? 0) % 2 ? [image.height, image.width] : [image.width, image.height];
  const angle = (Math.abs(old.straighten) * Math.PI) / 180, c = Math.cos(angle), s = Math.sin(angle);
  const scale = Math.min(w / (w * c + h * s), h / (w * s + h * c));
  const inner = (at: number) => (1 - scale) / 2 + at * scale;
  return { ...stored, crop: { x: inner(old.crop.x), y: inner(old.crop.y), width: old.crop.width * scale, height: old.crop.height * scale } };
}

export const recipeSchema = z.preprocess(upgradeRecipe, recipeObject);

// Remove field defaults before making a patch: Zod v4 applies defaults inside optional fields.
type PatchShape = {
  [K in keyof typeof recipeObject.shape]: z.ZodOptional<ReturnType<(typeof recipeObject.shape)[K]["removeDefault"]>>;
};
export const patchSchema = z.object(
  Object.fromEntries(Object.entries(recipeObject.shape).map(([key, value]) => [key, value.removeDefault().optional()])) as PatchShape,
).strict();

export const neutralRecipe = (): Recipe => recipeObject.parse({});
/** Where a photo starts. Reset returns here too, but keeps the lens profile found at import. A RAW file arrives unsharpened and with color speckle, which the camera removes from its own JPEGs. */
export const startingRecipe = (raw: boolean): Recipe =>
  raw ? { ...neutralRecipe(), sharpening: 40, noiseColor: 25 } : neutralRecipe();

export const neutralMixer = (): Mixer => mixerSchema.parse(Object.fromEntries(mixerColors.map((color) => [color, {}])));
export const neutralGrading = (): Grading => ({
  shadows: { hue: 0, saturation: 0, luminance: 0 },
  midtones: { hue: 0, saturation: 0, luminance: 0 },
  highlights: { hue: 0, saturation: 0, luminance: 0 },
  balance: 0,
});
export const neutralMaskAdjustments = (): MaskAdjustments => maskAdjustmentsSchema.parse({});

/** The groups Copy and Paste offer. Crop, retouching and masks belong to one picture, so they are off unless asked for. */
export const recipeGroups = {
  light: ["exposure", "contrast", "highlights", "shadows", "whites", "blacks", "curves"],
  color: ["temperature", "tint", "vibrance", "saturation", "monochrome", "mixer", "grading", "look"],
  effects: ["texture", "clarity", "dehaze", "vignette", "grain"],
  detail: ["sharpening", "noiseLuminance", "noiseColor"],
  lens: ["lensProfileOn", "lensDistortion", "lensVignette", "defringe"],
  crop: ["rotation", "flipX", "flipY", "straighten", "perspectiveX", "perspectiveY", "crop"],
  retouch: ["spots"],
  masks: ["masks"],
} as const satisfies Record<string, readonly (keyof Recipe)[]>;
export type RecipeGroup = keyof typeof recipeGroups;
