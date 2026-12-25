import { mixerColors, neutralGrading, neutralMixer, type Curve, type Curves, type Grading, type Mask, type Mixer, type Recipe } from "./recipe.js";

// A look is a set of adjustments laid under the person's own, at a chosen
// amount. The engine never hears of looks: `flattenRecipe` adds them in.

const lookNumbers = ["exposure", "contrast", "highlights", "shadows", "whites", "blacks", "temperature", "tint", "vibrance", "saturation", "texture", "clarity", "dehaze", "vignette", "grain"] as const;
type LookNumber = (typeof lookNumbers)[number];
export type Look = {
  id: string;
  name: string;
  group: "Clean" | "Color" | "Black & white";
  settings: Partial<Record<LookNumber, number>> & { monochrome?: boolean; curves?: Partial<Curves>; mixer?: Partial<Mixer>; grading?: Partial<Grading> };
};

const band = (hue: number, saturation: number, luminance: number) => ({ hue, saturation, luminance });
const wheel = band;
export const looks: readonly Look[] = [
  { id: "natural", name: "Natural", group: "Clean", settings: { contrast: 8, highlights: -18, shadows: 14, vibrance: 8, clarity: 4 } },
  { id: "bright", name: "Bright", group: "Clean", settings: { exposure: 0.3, highlights: -30, shadows: 28, whites: 8, vibrance: 10 } },
  { id: "crisp", name: "Crisp", group: "Clean", settings: { contrast: 18, highlights: -12, blacks: -10, clarity: 16, texture: 10, vibrance: 8 } },
  { id: "stage", name: "Stage", group: "Clean", settings: { exposure: 0.15, highlights: -45, shadows: 22, blacks: -8, saturation: -8, vibrance: 6, mixer: { magenta: band(0, -20, 0), purple: band(0, -20, 6), blue: band(0, -14, 6) } } },
  { id: "warm", name: "Warm", group: "Color", settings: { temperature: 14, contrast: 8, highlights: -14, vibrance: 8, grading: { highlights: wheel(42, 14, 0), shadows: wheel(28, 6, 0) } } },
  { id: "cool", name: "Cool", group: "Color", settings: { temperature: -12, contrast: 8, highlights: -10, saturation: -6, grading: { shadows: wheel(215, 14, 0) } } },
  { id: "film", name: "Film", group: "Color", settings: { contrast: -6, highlights: -22, vibrance: -6, grain: 18, curves: { rgb: [[0, 0.055], [0.25, 0.235], [0.5, 0.51], [0.75, 0.765], [1, 0.965]] }, grading: { shadows: wheel(200, 10, 0), highlights: wheel(45, 12, 0) } } },
  { id: "cinema", name: "Cinema", group: "Color", settings: { contrast: 14, highlights: -20, saturation: -8, vignette: -14, grading: { shadows: wheel(198, 24, -4), highlights: wheel(36, 20, 0) }, mixer: { orange: band(0, 8, 4) } } },
  { id: "muted", name: "Muted", group: "Color", settings: { contrast: -8, highlights: -20, shadows: 18, saturation: -28, vibrance: 8, curves: { rgb: [[0, 0.04], [0.5, 0.5], [1, 0.97]] } } },
  { id: "vivid", name: "Vivid", group: "Color", settings: { contrast: 16, highlights: -18, shadows: 10, vibrance: 34, saturation: 6, clarity: 8 } },
  { id: "mono", name: "Mono", group: "Black & white", settings: { monochrome: true, contrast: 10, highlights: -14, shadows: 8, clarity: 6 } },
  { id: "noir", name: "Noir", group: "Black & white", settings: { monochrome: true, contrast: 34, blacks: -22, highlights: -8, clarity: 16, vignette: -20, grain: 14 } },
  { id: "silver", name: "Silver", group: "Black & white", settings: { monochrome: true, contrast: -4, shadows: 18, highlights: -24, grain: 8, curves: { rgb: [[0, 0.05], [0.5, 0.52], [1, 0.97]] } } },
];
export const findLook = (id: string): Look | undefined => looks.find((look) => look.id === id);

/** What the engine renders: one set of numbers, and up to two curves per channel, the look's first. */
export type FlatRecipe = Omit<Recipe, "look" | "curves" | "mixer" | "grading" | "monochrome" | "masks"> & {
  curves: Curves[];
  mixer: Mixer | null;
  grading: Grading | null;
  /** 0 is full colour, 1 is black and white: a look's amount can stop in between. */
  monochrome: number;
  masks: FlatMask[];
};
type FlatMask = Omit<Mask, "parts"> & { parts: Omit<Mask["parts"][number], "on">[] };

const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
const towards = (curve: Curve | null | undefined, amount: number): Curve | null =>
  curve ? curve.map(([x, y]) => [x, x + (y - x) * amount] as [number, number]) : null;

/** Only what is on. A mask with nothing left that adds covers no area, inverted or not. */
function flatMask({ parts, ...mask }: Mask): FlatMask[] {
  const on = parts.filter((part) => part.on).map(({ op, shape }) => ({ op, shape }));
  return coversSomething({ parts }) ? [{ ...mask, parts: on }] : [];
}
export const coversSomething = ({ parts }: Pick<Mask, "parts">): boolean => parts.some(({ on, op }) => on && op === "add");

export function flattenRecipe(recipe: Recipe): FlatRecipe {
  const { look: ref, curves, mixer, grading, monochrome, masks, ...rest } = recipe;
  const flat: FlatRecipe = { ...rest, curves: [], mixer, grading, monochrome: monochrome ? 1 : 0, masks: masks.flatMap(flatMask) };
  const look = ref ? findLook(ref.id) : undefined;
  const amount = ref ? ref.amount / 100 : 0;
  if (look && amount) {
    const s = look.settings;
    for (const key of lookNumbers) if (s[key]) flat[key] = key === "exposure" ? clamp(flat[key] + s[key] * amount, 5) : key === "grain" ? Math.min(100, flat[key] + s[key] * amount) : clamp(flat[key] + s[key] * amount, 100);
    if (s.monochrome) flat.monochrome = Math.max(flat.monochrome, amount);
    if (s.curves) flat.curves.push({ rgb: towards(s.curves.rgb, amount), red: towards(s.curves.red, amount), green: towards(s.curves.green, amount), blue: towards(s.curves.blue, amount) });
    if (s.mixer) {
      const sum = structuredClone(mixer ?? neutralMixer());
      for (const color of mixerColors) for (const part of ["hue", "saturation", "luminance"] as const) sum[color][part] = clamp(sum[color][part] + (s.mixer[color]?.[part] ?? 0) * amount, 100);
      flat.mixer = sum;
    }
    if (s.grading) {
      // The person's own wheel wins; the look fills the ones left alone.
      const mix = structuredClone(grading ?? neutralGrading());
      for (const zone of ["shadows", "midtones", "highlights"] as const) {
        const from = s.grading[zone];
        if (from && !mix[zone].saturation && !mix[zone].luminance) mix[zone] = { hue: from.hue, saturation: from.saturation * amount, luminance: from.luminance * amount };
      }
      flat.grading = mix;
    }
  }
  if (curves) flat.curves.push(curves);
  return flat;
}
