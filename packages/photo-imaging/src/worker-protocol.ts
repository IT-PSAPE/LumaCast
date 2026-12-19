import type { ImageInfo, Recipe, RenderOptions } from "@lumacast/photo-model";

export type RenderWorkerRequest =
  | {
      id: string;
      type: "render";
      filePath: string;
      recipe: Recipe;
      options: RenderOptions;
    }
  | { id: string; type: "inspect"; filePath: string };

export type RenderWorkerResponse =
  | { type: "ready" }
  | { id: string; type: "rendered"; buf: Uint8Array }
  | { id: string; type: "inspected"; info: ImageInfo }
  | { id: string; type: "error"; error: string };
