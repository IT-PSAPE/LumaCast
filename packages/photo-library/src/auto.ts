import { randomUUID } from "node:crypto";
import { asArrived, autoSettingsSchema, type AutoJob, type AutoLight, type AutoSettings, type Flag, type Photo, type Recipe } from "@lumacast/photo-model";
import { each } from "./each.js";
import type { Measurer } from "./measurer.js";
import { choosePicks } from "./picking.js";
import type { PhotoService } from "./service.js";
import { same } from "./stored-photo.js";
import type { Suggestions } from "./suggest.js";

const AT_ONCE = 3;
const lightFields = ["exposure", "contrast", "highlights", "shadows", "whites", "blacks", "vibrance"] as const satisfies readonly (keyof AutoLight)[];
const lightOf = (recipe: Recipe) => Object.fromEntries(lightFields.map((key) => [key, recipe[key]])) as AutoLight;

/** Whether a person has set the light: it is neither as it arrived nor as Auto left it. */
const lightIsTheirs = (photo: Photo) => {
  const now = lightOf(photo.recipe);
  return !same(now, lightOf(asArrived(photo))) && !same(now, photo.autoLight && lightOf({ ...photo.recipe, ...photo.autoLight }));
};

/** Runs the chosen steps over a batch. The whole run is one undo step. */
export class AutoRunner {
  private running: Promise<void> | undefined;
  private cancelled = false;
  constructor(
    private readonly service: PhotoService,
    private readonly measurer: Measurer,
    private readonly suggest: Suggestions,
  ) {}

  start(ids: string[], settings: AutoSettings, redo = false, source = "UI"): AutoJob {
    if (this.running) throw new Error("BUSY: Auto is already running");
    const valid = autoSettingsSchema.parse(settings);
    // As they are now: a photo someone changes while this runs is left to them.
    const photos = this.service.photosByIds(ids).filter((photo) => !photo.missing);
    const job: AutoJob = { id: randomUUID(), status: "running", phase: valid.pick ? "choosing" : "editing", measured: 0, total: photos.length, done: 0, picked: 0, rejected: 0, edited: 0, skipped: 0, failed: 0 };
    this.service.auto = job;
    this.cancelled = false;
    this.running = this.run(job, photos, valid, redo, source)
      .catch((error: Error) => console.error("Auto stopped:", error.message))
      .finally(() => {
        job.status = this.cancelled ? "cancelled" : "completed";
        this.running = undefined;
        this.tell();
      });
    this.tell();
    return { ...job };
  }
  /** `id`: only if that run is the one going on. */
  cancel(id?: string) {
    if (id === undefined || id === this.service.auto?.id) this.cancelled = true;
  }
  /** Resolves when no run is going on. */
  async idle() {
    await this.running;
  }
  private tell() {
    this.service.emit("change", { kind: "jobs" });
  }

  private async run(job: AutoJob, photos: Photo[], settings: AutoSettings, redo: boolean, source: string) {
    const options = { source, group: job.id, label: photos.length === 1 ? "Auto" : `Auto, ${photos.length} photos` };
    const stopped = () => this.cancelled;
    const left = settings.pick ? await this.pick(job, photos, options, stopped) : photos;
    job.phase = "editing";
    const edits = settings.light || settings.straighten || settings.crop || settings.look;
    await each(left, AT_ONCE, async (photo) => {
      try {
        if (edits) await this.develop(job, photo, settings, redo, options);
      } catch {
        job.failed++;
      }
      job.done++;
      this.tell();
    }, stopped);
  }

  /** Flags the batch; returns the photos worth developing. */
  private async pick(job: AutoJob, photos: Photo[], options: { source: string; group: string; label: string }, stopped: () => boolean): Promise<Photo[]> {
    const candidates: Parameters<typeof choosePicks>[0] = [];
    await each(photos, AT_ONCE, async (photo) => {
      const measures = await this.measurer.get(photo).catch(() => null);
      if (measures) candidates.push({ id: photo.id, time: photo.capturedAt ?? photo.modifiedAt, taken: Boolean(photo.capturedAt), flag: photo.flag, measures });
      job.measured++;
      this.tell();
    }, stopped);
    if (stopped()) return [];
    const before = new Map(photos.map((photo) => [photo.id, photo]));
    const flags = [...choosePicks(candidates)].filter(([id]) => this.service.has(id) && this.service.photo(id).flag === before.get(id)!.flag);
    for (const flag of ["pick", "reject"] as const satisfies Flag[]) {
      const ids = flags.filter(([, value]) => value === flag).map(([id]) => id);
      if (ids.length) await this.service.metadata(ids, { flag }, options);
      job[flag === "pick" ? "picked" : "rejected"] = ids.length;
    }
    const rejected = photos.filter((photo) => this.service.has(photo.id) && this.service.photo(photo.id).flag === "reject");
    job.done += rejected.length;
    this.tell();
    return photos.filter((photo) => !rejected.includes(photo));
  }

  private async develop(job: AutoJob, photo: Photo, settings: AutoSettings, redo: boolean, options: { source: string; group: string; label: string }) {
    const patch: Partial<Recipe> = {};
    const next = () => ({ ...photo.recipe, ...patch });
    if (settings.straighten && (redo || (!photo.recipe.straighten && !photo.recipe.crop))) {
      const level = await this.suggest.straighten(photo, photo.recipe);
      if (level && level.straighten !== photo.recipe.straighten) {
        patch.straighten = level.straighten;
        if (redo && settings.crop) patch.crop = null;
      }
    }
    if (settings.crop && (redo || !photo.recipe.crop)) {
      const found = await this.suggest.crop(photo, next(), settings.cropShape);
      // Already well framed: a crop of everything would only look like an edit.
      if (found?.everyone) patch.crop = found.crop.width === 1 && found.crop.height === 1 ? null : found.crop;
      else job.skipped++;
    }
    let autoLight: AutoLight | undefined;
    if (settings.light && (redo || !lightIsTheirs(photo))) Object.assign(patch, (autoLight = await this.suggest.light(photo, next())));
    if (settings.look && (redo || !photo.recipe.look)) patch.look = settings.look;
    if (this.cancelled || !Object.keys(patch).length) return;
    const now = this.service.has(photo.id) ? this.service.photo(photo.id) : null;
    if (!now || now.revision !== photo.revision) return;
    const [result] = await this.service.edit([{ id: photo.id, expectedRevision: photo.revision, patch }], { ...options, autoLight });
    if (result!.revision !== photo.revision) job.edited++;
  }
}
