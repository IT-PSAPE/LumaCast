import type { AutoLight, CropShape, Photo, Recipe } from "@lumacast/photo-model";
import type { PhotoEngine } from "@lumacast/photo-imaging";
import { suggestCrop } from "./framing.js";
import type { Measurer } from "./measurer.js";

/** Lines closer to level than this look level. */
const LEVEL = 0.25;
/** A stronger tilt is more likely meant than a mistake. */
const MAX_TURN = 12;

/** Proposals for one photo with the given edit. Nothing is changed. */
export class Suggestions {
  constructor(
    private readonly engine: PhotoEngine,
    private readonly measurer: Measurer,
  ) {}
  light(photo: Photo, recipe: Recipe): Promise<AutoLight> {
    // A look is meant to change the light; judge the picture under it.
    return this.engine.autoLight(photo.path, { ...recipe, look: null });
  }
  whiteBalance(photo: Photo, recipe: Recipe, at?: readonly [number, number]) {
    return this.engine.whiteBalance(photo.path, recipe, at);
  }
  async straighten(photo: Photo, recipe: Recipe): Promise<{ straighten: number } | null> {
    const { tilt } = await this.measurer.get(photo);
    if (tilt === null || Math.abs(tilt) > MAX_TURN) return null;
    const turn = Math.abs(tilt) < LEVEL ? 0 : tilt;
    // Straightening comes after mirroring, which turns the tilt round.
    return { straighten: (recipe.flipX === recipe.flipY ? turn : -turn) || 0 };
  }
  async crop(photo: Photo, recipe: Recipe, shape: CropShape) {
    return suggestCrop(photo, recipe, shape, (await this.measurer.get(photo)).faces);
  }
}
