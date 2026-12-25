import type { Photo, PhotoMeasures } from "@lumacast/photo-model";
import type { PhotoEngine } from "@lumacast/photo-imaging";
import type { PhotoService } from "./service.js";
import { measuresSchema } from "./stored-photo.js";

const AT_ONCE = 2;
const SAVE_EVERY_MS = 500;

/** Measures photos in the background after import, and at once when someone needs the numbers. */
export class Measurer {
  private readonly pending = new Map<string, Promise<PhotoMeasures>>();
  private readonly failed = new Set<string>();
  private fresh = new Map<string, PhotoMeasures>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = 0;
  private closed = false;
  constructor(
    private readonly service: PhotoService,
    private readonly engine: Pick<PhotoEngine, "measure">,
    /** Runs before a photo is measured in the background: its thumbnail, while the file is open anyway. */
    private readonly before: (photo: Photo) => Promise<unknown> = async () => {},
    /** Resolves when nothing more urgent is going on: an export. */
    private readonly quiet: () => Promise<unknown> = async () => {},
  ) {}

  get(photo: Photo): Promise<PhotoMeasures> {
    const known = this.service.has(photo.id) ? this.service.photo(photo.id).measures : undefined;
    if (known) return Promise.resolve(known);
    const fresh = this.fresh.get(photo.id);
    if (fresh) return Promise.resolve(fresh);
    const pending = this.pending.get(photo.id);
    if (pending) return pending;
    const work = this.engine.measure(photo.path).then((measures) => {
      if (!measuresSchema.safeParse(measures).success) throw new Error("This photo could not be measured");
      this.fresh.set(photo.id, measures);
      this.timer ??= setTimeout(() => void this.save(), SAVE_EVERY_MS);
      return measures;
    }).finally(() => this.pending.delete(photo.id));
    this.pending.set(photo.id, work);
    return work;
  }
  /** Fills in what is missing. Call when photos arrive; does nothing while already at it. */
  start() {
    for (; this.running < AT_ONCE; this.running++) void this.work().finally(() => this.running--);
  }
  private async work() {
    // Let the import or launch that started this get on with it first.
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (;;) {
      await this.quiet();
      const photo = this.next();
      if (!photo || this.closed) return;
      this.failed.add(photo.id);
      await this.before(photo).catch(() => {});
      if (this.closed) return;
      // On success it is no longer without measures; on failure it is not tried again until the next launch.
      await this.get(photo).then(() => this.failed.delete(photo.id), () => {});
    }
  }
  private next(): Photo | undefined {
    return this.service.allPhotos().find((photo) => !photo.measures && !photo.missing && !this.fresh.has(photo.id) && !this.failed.has(photo.id));
  }
  async save() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.fresh;
    if (!batch.size) return;
    await this.service.learn(batch.keys(), (photo) => ({ measures: batch.get(photo.id)! })).catch(() => {});
    for (const [id, measures] of batch) if (this.fresh.get(id) === measures) this.fresh.delete(id);
  }
  async close() {
    this.closed = true;
    await this.save();
  }
}
