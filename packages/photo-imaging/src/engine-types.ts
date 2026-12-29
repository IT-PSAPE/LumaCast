import type { AutoLight, Histogram, ImageInfo, LensProfile, PhotoMeasures, Recipe, RenderStats } from "@lumacast/photo-model";

/** Who is waiting. Someone dragging a slider goes before thumbnails, and thumbnails before exports. */
export type RenderPriority = "interactive" | "visible" | "background";

export type RenderRequest = {
  path: string;
  recipe: Recipe;
  /** Longest side of the finished picture; never enlarges. Leave out for full size. */
  maxEdge?: number;
  /** Only this part of the finished picture (0..1), at `maxEdge` measured on the whole. For looking closely at full size. */
  region?: { x: number; y: number; width: number; height: number };
  /** Ignore the crop and show the whole frame, for the crop tool. Empty corners come out transparent. */
  uncropped?: boolean;
  priority?: RenderPriority;
  /** Allows a quicker, half-size reading of a RAW file. For thumbnails only. */
  draft?: boolean;
  histogram?: boolean;
  /** Return the strength of this mask (0..255 in every channel) instead of the picture. */
  maskId?: string;
};
export type RenderedPixels = {
  width: number;
  height: number;
  /** 8-bit RGBA, top row first. */
  data: Uint8Array;
  /** Of the whole finished picture when no region is asked for. */
  histogram?: Histogram;
};
export type EncodeRequest = Omit<RenderRequest, "histogram" | "maskId"> & {
  format: "jpeg" | "png" | "webp";
  quality?: number;
  /** Lowers the quality of a JPEG or WebP, though not below `LEAST_EXPORT_QUALITY`, until the file is no larger than the original. */
  withinOriginal?: boolean;
  /** A little sharpness for the finished size. */
  sharpen?: boolean;
  /** Camera data in the file, unless off: when it was taken, with what, by whom. */
  metadata?: boolean;
};

/** Reads and renders photos. One implementation, over the native addon, serves the screen, thumbnails, exports and the assistant alike. */
export interface PhotoEngine {
  /** Size and camera data only; does not decode the picture. */
  inspect(path: string): Promise<ImageInfo>;
  /** The camera's own small JPEG inside the file, upright, or null. Quick enough to show while a RAW file is still being read. */
  embeddedPreview(path: string, maxEdge: number): Promise<Uint8Array | null>;
  render(request: RenderRequest): Promise<RenderedPixels>;
  /** An encoded file with its colour profile embedded. */
  encode(request: EncodeRequest): Promise<Uint8Array>;
  measure(path: string): Promise<PhotoMeasures>;
  /** Numbers about a finished picture. */
  stats(path: string, recipe: Recipe): Promise<RenderStats>;
  /** Light settings that suit this photo as it is cropped and balanced now. */
  autoLight(path: string, recipe: Recipe): Promise<AutoLight>;
  /** White balance that makes this place on the photo (0..1, image coordinates) neutral; without a place, the engine judges the whole picture. */
  whiteBalance(path: string, recipe: Recipe, at?: readonly [number, number]): Promise<Pick<Recipe, "temperature" | "tint">>;
  /** Where the engine would take the replacement for a blemish from, as an offset in image coordinates. The lens settings of the recipe decide where on the sensor that is. */
  healSource(path: string, recipe: Recipe, spot: Recipe["spots"][number]): Promise<readonly [number, number]>;
  close(): Promise<void>;
}
export type LensMatch = { profile: LensProfile | null; message: string; warnings: string[] };
