import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import { isRawFile, startingRecipe, type Photo, type Shoot } from "@lumacast/photo-model";
import { matchLensProfile, type PhotoEngine } from "@lumacast/photo-imaging";
import { each } from "./each.js";
import { Originals, sameInPlace } from "./identity.js";
import { collectImportCandidates, type ImportError } from "./import-scan.js";
import type { PhotoService } from "./service.js";
import { newShoot } from "./shoots.js";

export type ImportRequest = { paths: string[]; shootId?: string; name?: string };
export type ImportResult = {
  shootId: string | null;
  imported: string[];
  found: string[];
  already: string[];
  errors: ImportError[];
};

const READ_AT_ONCE = 6;
/** Photos are added this often while the rest are read, so culling can start. */
const ADD_EVERY_MS = 250;
/** Folder names cameras give; the date says more. */
const CAMERA_FOLDER = /^(dcim|\d{3}[a-z0-9_]{5})$/i;

const dateName = (iso: string | null) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(iso ? new Date(iso) : new Date());

async function folderName(inputs: string[]): Promise<string | null> {
  if (inputs.length !== 1) return null;
  const isFolder = await stat(inputs[0]!).then((s) => s.isDirectory(), () => false);
  const name = isFolder ? path.basename(path.resolve(inputs[0]!)) : "";
  return name && !CAMERA_FOLDER.test(name) ? name : null;
}

export class Importer {
  private counts: { done: number; total: number } | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  /** Imports started before the last cancel stop. */
  private cancels = 0;
  constructor(
    private readonly service: PhotoService,
    private readonly engine: Pick<PhotoEngine, "inspect">,
    /** Tells the rest of the app that photos arrived. */
    private readonly onAdded: () => void = () => {},
  ) {}

  /** Resolves when no import is going on. */
  async idle() {
    await this.tail;
  }
  progress() {
    return this.counts && { ...this.counts };
  }
  /** What has arrived stays. */
  cancel() {
    this.cancels++;
  }
  /** Imports run one after another. */
  run(request: ImportRequest, source = "UI"): Promise<ImportResult> {
    const ticket = this.cancels;
    if (request.shootId) this.service.shoot(request.shootId);
    const run = this.tail.then(() => this.read(request, source, () => this.cancels !== ticket));
    this.tail = run.catch(() => {});
    return run.finally(() => (this.counts = null));
  }

  private async read(request: ImportRequest, source: string, stopped: () => boolean): Promise<ImportResult> {
    const { candidates, errors } = await collectImportCandidates(request.paths);
    const known = new Originals(this.service.allPhotos());
    const result: ImportResult = { shootId: request.shootId ?? null, imported: [], found: [], already: [], errors };
    const folder = request.name?.trim() || (await folderName(request.paths));
    let shoot: Shoot | undefined = request.shootId ? this.service.shoot(request.shootId) : undefined;
    let waiting: Photo[] = [];
    /** Photos whose file turned out to be another one: a used memory card. By id, with that path. */
    let replaced = new Map<string, string>();
    let adding: Promise<void> = Promise.resolve();
    let lastAdd = 0;
    const add = () => {
      const batch = waiting, lost = replaced;
      waiting = [];
      replaced = new Map();
      lastAdd = Date.now();
      adding = adding.then(async () => {
        if (lost.size) await this.service.learn(lost.keys(), (photo) => (photo.missing || photo.path !== lost.get(photo.id) ? null : { missing: true }));
        if (!batch.length) return;
        const first = !result.imported.length;
        shoot ??= newShoot(folder ?? dateName(batch[0]!.capturedAt));
        // A shoot removed while photos were still arriving comes back with them.
        await this.service.add(batch.map((photo) => ({ ...photo, shootId: shoot!.id })), shoot, { source, ...(first && { action: `Import into ${shoot.name}` }) });
        result.shootId = shoot.id;
        result.imported.push(...batch.map((photo) => photo.id));
        this.onAdded();
      });
      return adding;
    };
    this.counts = { done: 0, total: candidates.length };
    await each(candidates, READ_AT_ONCE, async (file) => {
      try {
        const info = await stat(file);
        const original = { path: file, name: path.basename(file), size: info.size, modifiedAt: info.mtime.toISOString() };
        // A file not touched since it was imported need not be read again.
        const untouched = known.at(file).find((photo) => photo.size === original.size && photo.modifiedAt === original.modifiedAt);
        const details = untouched ?? (await this.engine.inspect(file));
        const capturedAt = untouched ? untouched.capturedAt : (details.metadata?.Captured ?? null);
        const match = untouched ?? known.match({ ...original, capturedAt });
        for (const other of known.at(file)) if (!sameInPlace(other, { ...original, capturedAt })) replaced.set(other.id, file);
        if (match) {
          const back = this.service.has(match.id) && this.service.photo(match.id).missing;
          if (back) await this.service.learn([match.id], () => ({ ...original, folder: path.dirname(file), missing: undefined }));
          (back ? result.found : result.already).push(match.id);
          return;
        }
        const raw = isRawFile(file);
        const { width, height, format, metadata } = details;
        const photo: Photo = {
          ...original,
          id: randomUUID(),
          folder: path.dirname(file),
          width,
          height,
          format,
          ...(metadata && { metadata }),
          importedAt: new Date().toISOString(),
          capturedAt,
          shootId: "",
          rating: 0,
          flag: null,
          // Cameras correct the lens in their own JPEGs.
          recipe: { ...startingRecipe(raw), ...(raw && { lensProfile: matchLensProfile(metadata ?? {}).profile }) },
          revision: 0,
        };
        known.add(photo);
        waiting.push(photo);
      } catch (error) {
        errors.push({ path: file, message: (error as Error).message });
      } finally {
        if (this.counts) this.counts.done++;
        if (Date.now() - lastAdd >= ADD_EVERY_MS) void add().catch(() => {});
      }
    }, stopped);
    await add();
    // Everything was here already: show where.
    const seen = [...result.found, ...result.already].find((id) => this.service.has(id));
    if (!result.imported.length && seen && !request.shootId) result.shootId = this.service.photo(seen).shootId;
    return result;
  }
}
