// What the engine measures about a photo. Curating, automatic crops and the
// assistant's checks all read these numbers.

/** A face, in image coordinates (0..1 on the upright photo). */
export type Face = { x: number; y: number; width: number; height: number; confidence: number; /** 0..100, how sharp the face itself is. */ sharpness: number };

/** Measured once from the original, before any edit. */
export type PhotoMeasures = {
  /** 0..100. The sharpest part of the picture, so a blurred background does not count against it. */
  sharpness: number;
  /** Mean brightness as displayed, 0..1. */
  brightness: number;
  /** Shares of the picture (0..1) that are lost to black or white. */
  blackShare: number;
  whiteShare: number;
  faces: Face[];
  /** Degrees to turn clockwise to level the picture, or null when nothing shows which way is up. */
  tilt: number | null;
  /** 16 hex digits; near-identical pictures differ in few bits. */
  fingerprint: string;
};

/** Counts for a finished picture, 256 bins for each channel. */
export type Histogram = { red: number[]; green: number[]; blue: number[]; luminance: number[] };

/** How a rendered picture came out, for checking an edit by numbers. */
export type RenderStats = {
  /** All as displayed, 0..1. */
  mean: number;
  median: number;
  low: number;
  high: number;
  contrast: number;
  /** Shares of the picture with a channel at its limit. */
  blackShare: number;
  whiteShare: number;
  saturation: number;
  /** Positive leans warm / magenta, in CIELAB units over the near-neutral parts. */
  warmth: number;
  tint: number;
};

export type AutoLight = Pick<import("./recipe.js").Recipe, "exposure" | "contrast" | "highlights" | "shadows" | "whites" | "blacks" | "vibrance">;
