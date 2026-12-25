import { stat } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import type * as Native from "@lumacast/photo-native";
import { isRawFile } from "@lumacast/photo-model";
import sharp, { type Metadata } from "sharp";
import { isAdobeRgb } from "./camera.js";
import type { RenderPriority } from "./engine-types.js";
import { adobeSource, readProfile, srgbSource } from "./icc.js";

// Opened photos, kept while memory allows. A photo asked for twice is read once.

const MAX_PIXELS = 160_000_000;
/** For photos at rest. Work in flight needs about as much again, which keeps the process near a quarter of the memory, 3 GB at most. */
const MEMORY = Math.min(1_300_000_000, Math.max(400_000_000, totalmem() / 9));
const urgency: Record<RenderPriority, number> = { interactive: 2, visible: 1, background: 0 };

type Entry = { photo: Native.OpenedPhoto; users: number; dropped: boolean };
type Pending = { priority: RenderPriority; started: boolean; work: Promise<Entry> };

const damaged = (cause: unknown) => {
  const foreign = cause instanceof Error && /unsupported image format/.test(cause.message);
  throw new Error(foreign ? "This kind of file is not supported." : "The picture is damaged or incomplete.", { cause });
};

export async function rasterMetadata(path: string): Promise<Metadata> {
  const meta = await sharp(path, { limitInputPixels: MAX_PIXELS }).metadata().catch(damaged);
  if (!["jpeg", "png", "webp", "tiff"].includes(meta.format ?? "")) throw new Error("This kind of file is not supported.");
  if ((meta.pages ?? 1) > 1) throw new Error("Files with several pictures are not supported.");
  return meta;
}

/** Few files are decoded at once, so a folder of photos neither floods memory nor holds up the one on screen. */
class Gate {
  private readonly places = Math.max(2, Math.min(4, availableParallelism() - 1));
  private taken = 0;
  private urgent = 0;
  private readonly waiting: { rank: number; size: number; go: () => void }[] = [];

  /** `size` counts places: a full-size RAW file takes all of them. `finishing` goes before opening the next photo. */
  async run<T>(priority: RenderPriority, size: number, work: () => Promise<T>, finishing = false): Promise<T> {
    const places = Math.min(size, this.places);
    if (priority === "interactive") this.urgent++;
    else {
      await new Promise<void>((go) => {
        this.waiting.push({ rank: urgency[priority] + (finishing ? 0.5 : 0), size: places, go });
        this.admit();
      });
    }
    try {
      return await work();
    } finally {
      if (priority === "interactive") this.urgent--;
      else this.taken -= places;
      this.admit();
    }
  }

  /** Someone at the screen waits for `work`, which began for another reason: nothing new starts next to it. */
  async hurry<T>(work: Promise<T>): Promise<T> {
    this.urgent++;
    try {
      return await work;
    } finally {
      this.urgent--;
      this.admit();
    }
  }

  private admit() {
    this.waiting.sort((a, b) => b.rank - a.rank);
    for (let next = this.waiting[0]; next; next = this.waiting[0]) {
      // While someone waits at the screen, everything else gets one file at a time, and no full-size RAW file.
      if (this.urgent ? this.taken > 0 || next.size === this.places : this.taken + next.size > this.places) return;
      this.waiting.shift();
      this.taken += next.size;
      next.go();
    }
  }
}

export class PhotoStore {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, Pending>();
  readonly gate = new Gate();
  private bytes = 0;
  private closed = false;
  constructor(private readonly native: typeof Native) {
    sharp.cache(false); // it would hold on to whole decoded files
  }

  /**
   * Opens the photo, or finds it open, and keeps it open while `work` runs. With
   * `edge` a smaller reading will do, as long as its long side has that many pixels.
   */
  async use<T>(path: string, options: { priority: RenderPriority; edge?: number }, work: (photo: Native.OpenedPhoto) => Promise<T>): Promise<T> {
    const { size, mtimeMs } = await stat(path);
    const key = `${path}\0${size}\0${mtimeMs}\0`;
    const shrink = options.edge ? await this.shrinkFor(path, options.edge) : 1;
    let entry: Entry | undefined;
    for (let s = 1; s <= shrink && !entry; s *= 2) entry = this.find(key + s);
    entry ??= await this.open(key + shrink, path, shrink, options.priority);
    entry.users++;
    try {
      return await work(entry.photo);
    } finally {
      entry.users--;
      this.releaseIfDone(entry);
    }
  }

  close() {
    this.closed = true;
    for (const key of [...this.entries.keys()]) this.drop(key);
    this.native.forget();
  }

  /** The picture the camera stored inside a RAW file, upright, no larger than `edge`. */
  async cameraPicture(path: string, edge: number, priority: RenderPriority) {
    const preview = await this.native.rawPreview(path, priority);
    if (!preview) return null;
    const packed = preview.width ? { raw: { width: preview.width, height: preview.height, channels: 3 as const } } : {};
    const { data, info } = await sharp(preview.data, { failOn: "none", ...packed })
      .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true }).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
    return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }).rotate(preview.turn * 90);
  }

  /** How many times smaller a file may be read: 1, 2, 4 or 8. */
  private async shrinkFor(path: string, edge: number) {
    if (isRawFile(path)) return 2;
    const { format, width, height } = await sharp(path).metadata();
    const spare = Math.max(width, height) / edge;
    // Only JPEG gets quicker from it.
    return format !== "jpeg" || spare < 2 ? 1 : spare < 4 ? 2 : spare < 8 ? 4 : 8;
  }

  private find(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }

  private open(key: string, path: string, shrink: number, priority: RenderPriority): Promise<Entry> {
    const running = this.pending.get(key);
    if (running && urgency[running.priority] >= urgency[priority]) return running.work;
    // Something urgent joins a reading under way, but does not wait in the queue for one.
    if (running?.started) return priority === "interactive" ? this.gate.hurry(running.work) : running.work;
    const mine = { priority, started: false } as Pending;
    this.pending.set(key, mine);
    const work = this.gate.run(priority, isRawFile(path) ? (shrink > 1 ? 2 : 4) : 1, async () => {
      const kept = this.find(key), other = this.pending.get(key);
      if (kept) return kept;
      if (other && other !== mine && other.started) return other.work;
      mine.started = true;
      return this.keep(key, await this.read(path, shrink, priority));
    });
    mine.work = work;
    const done = () => {
      if (this.pending.get(key) === mine) this.pending.delete(key);
    };
    work.then(done, done);
    return work;
  }

  private keep(key: string, photo: Native.OpenedPhoto): Entry {
    this.drop(key);
    const entry: Entry = { photo, users: 0, dropped: false };
    this.entries.set(key, entry);
    this.bytes += photo.bytes;
    for (const old of [...this.entries.keys()]) if (this.closed || (this.bytes > MEMORY && old !== key)) this.drop(old);
    return entry;
  }

  private drop(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.photo.bytes;
    entry.dropped = true;
    // Whoever was just handed this photo gets to say so first.
    setImmediate(() => this.releaseIfDone(entry));
  }

  private releaseIfDone(entry: Entry) {
    if (entry.dropped && entry.users === 0) this.native.release(entry.photo.handle);
  }

  private read(path: string, shrink: number, priority: RenderPriority) {
    return isRawFile(path) ? this.readRaw(path, shrink > 1, priority) : this.readRaster(path, shrink, priority);
  }

  private async readRaw(path: string, quick: boolean, priority: RenderPriority) {
    const picture = await this.cameraPicture(path, 1024, priority).catch(() => null);
    const shown = await picture?.raw().toBuffer({ resolveWithObject: true });
    const reference = shown?.info.channels === 3 ? { data: shown.data, width: shown.info.width, height: shown.info.height } : null;
    return this.native.openRaw(path, quick, reference, priority);
  }

  private async readRaster(path: string, shrink: number, priority: RenderPriority) {
    const meta = await rasterMetadata(path);
    const { width: fullWidth, height: fullHeight } = meta.autoOrient;
    const sixteenBit = meta.depth === "ushort", range = sixteenBit ? 65536 : 256;
    const isRgb = meta.space === "srgb" || meta.space === "rgb" || meta.space === "rgb16";
    const own = !isRgb ? null : meta.icc ? readProfile(meta.icc, range) : isAdobeRgb(meta) ? adobeSource(range) : srgbSource(range);
    // Anything unusual (print colours, grey, table profiles) goes through sharp's own conversion to sRGB.
    let image = sharp(path, { limitInputPixels: MAX_PIXELS, failOn: "error", ignoreIcc: own !== null, autoOrient: true });
    if (meta.hasAlpha) image = image.flatten({ background: "white" });
    if (shrink > 1) image = image.resize({ width: Math.ceil(fullWidth / shrink), height: Math.ceil(fullHeight / shrink), fit: "fill" });
    const { data, info } = await image.toColourspace(sixteenBit ? "rgb16" : "srgb").raw({ depth: sixteenBit ? "ushort" : "uchar" }).toBuffer({ resolveWithObject: true })
      .catch(damaged);
    const photo = await this.native.openPixels({ data, width: info.width, height: info.height, channels: info.channels, sixteenBit, ...(own ?? srgbSource(range)), fullWidth, fullHeight }, priority);
    // Up to a few hundred megabytes: too much to leave until the garbage collector comes round.
    if (data.byteLength === data.buffer.byteLength) (data.buffer as ArrayBuffer & { transfer(length: number): ArrayBuffer }).transfer(0);
    return photo;
  }
}
