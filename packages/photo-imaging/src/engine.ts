import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { flattenRecipe, isRawFile, LEAST_EXPORT_QUALITY, outputSize, type ImageInfo } from "@lumacast/photo-model";
import type * as Native from "@lumacast/photo-native";
import { encodeWithin } from "./encode-within.js";
import type { PhotoEngine, RenderPriority, RenderRequest } from "./engine-types.js";

/** The format has no room for larger numbers. */
const WEBP_EDGE = 16383;

/** The addon and sharp are loaded by the first call, so importing this package stays free of both. */
async function load() {
  const [{ default: sharp }, { PhotoStore, rasterMetadata }, camera, icc] = await Promise.all([import("sharp"), import("./store.js"), import("./camera.js"), import("./icc.js")]);
  const native = createRequire(import.meta.url)("@lumacast/photo-native") as typeof Native;
  return { native, sharp, store: new PhotoStore(native), rasterMetadata, ...camera, ...icc };
}

export function createPhotoEngine(): PhotoEngine {
  let loading: ReturnType<typeof load> | undefined;
  const parts = () => (loading ??= load());

  async function inspect(path: string): Promise<ImageInfo> {
    const { native, rasterMetadata, cameraFromExif, cameraFromRaw } = await parts();
    const { size } = await stat(path);
    if (isRawFile(path)) {
      const raw = await native.rawInfo(path, "visible");
      return { width: raw.width, height: raw.height, format: path.split(".").pop()!.toLowerCase(), size, metadata: cameraFromRaw(raw) };
    }
    const meta = await rasterMetadata(path);
    const metadata = cameraFromExif(meta);
    if (meta.space) metadata["Color space"] = meta.space;
    metadata["Bit depth"] = String(meta.bitsPerSample ?? 8);
    if (meta.density) metadata.Density = `${meta.density} DPI`;
    return { width: meta.autoOrient.width, height: meta.autoOrient.height, format: meta.format!, size, metadata };
  }

  async function draw(request: RenderRequest, channels: 3 | 4) {
    const { native, store } = await parts();
    const priority = request.priority ?? "visible";
    // Half as many pixels again as the thumbnail leaves room for a crop and for clean scaling.
    const edge = request.draft && request.maxEdge && !request.region ? Math.max(700, request.maxEdge * 1.5) : undefined;
    const { maxEdge, region, uncropped, histogram, maskId } = request;
    return store.use(request.path, { priority, edge }, (photo) =>
      native.render(photo.handle, flattenRecipe(request.recipe), { maxEdge, region, uncropped, histogram, maskId, channels, keep: priority === "interactive" }, priority));
  }

  /** Runs `work` on a photo read just large enough for what is judged. */
  async function judge<T>(path: string, priority: RenderPriority, edge: number, work: (native: typeof Native, photo: Native.PhotoHandle) => Promise<T>) {
    const { native, store } = await parts();
    return store.use(path, { priority, edge }, (photo) => work(native, photo.handle));
  }

  return {
    inspect,
    async embeddedPreview(path, maxEdge) {
      const { sharp, store } = await parts();
      if (isRawFile(path)) return (await store.cameraPicture(path, maxEdge, "interactive"))?.jpeg({ quality: 85 }).toBuffer() ?? null;
      // Any other file is its own preview, read at a fraction of its size.
      return sharp(path, { failOn: "none", autoOrient: true }).resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    },
    render: (request) => draw(request, 4),
    async encode(request) {
      const { sharp, store, asTiff, outputProfile, exifForExport } = await parts();
      const quality = request.quality ?? 92;
      const info = await inspect(request.path), full = outputSize(info, request.recipe);
      if (request.format === "webp" && Math.min(Math.max(full.width, full.height), request.maxEdge ?? Infinity) > WEBP_EDGE)
        throw new Error(`WebP pictures can be ${WEBP_EDGE} pixels wide or high at most. Choose a smaller size or another format.`);
      const [picture, profile] = await Promise.all([draw(request, 3), outputProfile()]);
      const open = (pixels: Uint8Array) => sharp(asTiff(pixels, picture.width, picture.height, profile), { limitInputPixels: false }).keepIccProfile();
      return store.gate.run(request.priority ?? "visible", 1, async () => {
        // Making a picture smaller softens it; at full size it needs less. Done once, however often the picture is then encoded.
        const sharpness = request.maxEdge ? { sigma: 0.6, m1: 0.4, m2: 1.4 } : { sigma: 0.8, m1: 0.3, m2: 0.9 };
        let image = open(request.sharpen ? await open(picture.data).sharpen(sharpness).raw().toBuffer() : picture.data);
        if (request.metadata !== false) image = image.withExif(exifForExport(info.metadata ?? {}));
        // Filtering each row takes twice as long and makes photos up to 40% smaller, without loss.
        if (request.format === "png") return image.png({ compressionLevel: 6, adaptiveFiltering: true }).toBuffer();
        const at = (q: number) => (request.format === "webp"
          ? image.clone().webp({ quality: q, smartSubsample: true })
          : image.clone().jpeg({ quality: q, chromaSubsampling: q >= 90 ? "4:4:4" : "4:2:0" })).toBuffer();
        return request.withinOriginal ? encodeWithin(info.size, quality, LEAST_EXPORT_QUALITY, at) : at(quality);
      }, true);
    },
    measure: (path) => judge(path, "background", 1600, (native, photo) => native.measure(photo, "background")),
    stats: (path, recipe) => judge(path, "visible", 1280, (native, photo) => native.stats(photo, flattenRecipe(recipe), "visible")),
    autoLight: (path, recipe) => judge(path, "visible", 1280, (native, photo) => native.autoLight(photo, flattenRecipe(recipe), "visible")),
    whiteBalance: (path, recipe, at) => judge(path, "visible", 1280, (native, photo) => native.whiteBalance(photo, flattenRecipe(recipe), at ?? null, "visible")),
    async healSource(path, recipe, spot) {
      const { native, store } = await parts();
      return store.use(path, { priority: "interactive" }, (photo) => native.healSource(photo.handle, flattenRecipe(recipe), spot, "interactive"));
    },
    async close() {
      if (loading) (await loading).store.close();
    },
  };
}
