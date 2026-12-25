// The addon as @lumacast/photo-imaging uses it. Apps go through that package.

/** A recipe with every value filled in and groups resolved, read by name in src/recipe_read.cc. */
export type FlatRecipe = object;
export type Spot = object;
export type Histogram = { red: number[]; green: number[]; blue: number[]; luminance: number[] };
export type Face = { x: number; y: number; width: number; height: number; confidence: number; sharpness: number };
export type Measures = { sharpness: number; brightness: number; blackShare: number; whiteShare: number; faces: Face[]; tilt: number | null; fingerprint: string };
export type Stats = {
  mean: number; median: number; low: number; high: number; contrast: number;
  blackShare: number; whiteShare: number; saturation: number; warmth: number; tint: number;
};
export type AutoLight = { exposure: number; contrast: number; highlights: number; shadows: number; whites: number; blacks: number; vibrance: number };

export type Priority = 'interactive' | 'visible' | 'background';
declare const photo: unique symbol;
export type PhotoHandle = { readonly [photo]: true };
export type OpenedPhoto = { handle: PhotoHandle; width: number; height: number; bytes: number };
export type RawInfo = {
  width: number; height: number; make: string; model: string; lens: string;
  iso: number; shutter: number; aperture: number; focal: number;
  /** Seconds, as the camera's clock showed them, read as local time. */
  timestamp: number;
  bits: number;
};
/** `data` is a JPEG, or packed RGB when `width` is not 0. `turn` counts quarter turns clockwise still to make. */
export type RawPreview = { data: Uint8Array; width: number; height: number; turn: number };
export type PixelSource = {
  data: Uint8Array; width: number; height: number; channels: number; sixteenBit: boolean;
  /** Light for every stored value, for red, green and blue. */
  curves: [Float32Array, Float32Array, Float32Array];
  /** From that light to XYZ (D65), row by row. */
  matrix: number[];
  fullWidth: number; fullHeight: number;
};
export type RenderOptions = {
  maxEdge?: number;
  region?: { x: number; y: number; width: number; height: number };
  uncropped?: boolean;
  channels?: 3 | 4;
  histogram?: boolean;
  maskId?: string;
  /** Keep the prepared picture, for a slider that will move again. */
  keep?: boolean;
};

export function rawInfo(path: string, priority: Priority): Promise<RawInfo>;
export function rawPreview(path: string, priority: Priority): Promise<RawPreview | null>;
export function openRaw(path: string, quick: boolean, reference: { data: Uint8Array; width: number; height: number } | null, priority: Priority): Promise<OpenedPhoto>;
export function openPixels(source: PixelSource, priority: Priority): Promise<OpenedPhoto>;
/** Frees the pixels as soon as running work lets go of them. */
export function release(photo: PhotoHandle): void;
/** Drops what is kept from the last renders. */
export function forget(): void;
export function render(photo: PhotoHandle, recipe: FlatRecipe, options: RenderOptions, priority: Priority): Promise<{ width: number; height: number; data: Uint8Array; histogram?: Histogram }>;
export function measure(photo: PhotoHandle, priority: Priority): Promise<Measures>;
export function stats(photo: PhotoHandle, recipe: FlatRecipe, priority: Priority): Promise<Stats>;
export function autoLight(photo: PhotoHandle, recipe: FlatRecipe, priority: Priority): Promise<AutoLight>;
export function whiteBalance(photo: PhotoHandle, recipe: FlatRecipe, at: readonly [number, number] | null, priority: Priority): Promise<{ temperature: number; tint: number }>;
export function healSource(photo: PhotoHandle, recipe: FlatRecipe, spot: Spot, priority: Priority): Promise<[number, number]>;
/** Geometry in one step, for the test that compares it with photo-model. */
export function placeOf(recipe: FlatRecipe, width: number, height: number, x: number, y: number, toImage: boolean): [number, number];
