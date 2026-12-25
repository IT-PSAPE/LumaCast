import { randomUUID } from "node:crypto";
import { readdir, realpath, stat, writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { PhotoService } from "./service.js";
import type { ExportJob, Photo } from "@lumacast/photo-model";
import { exportNames, exportNamingSchema, MAX_PHOTO_BATCH_SIZE, readExportNaming } from "@lumacast/photo-model";
import type { PhotoEngine } from "@lumacast/photo-imaging";
import { each } from "./each.js";
import { placeWithoutOverwrite } from "./place-file.js";
export const exportSchema = z
  .object({
    ids: z.array(z.string()).min(1).max(MAX_PHOTO_BATCH_SIZE),
    directory: z.string().min(1),
    format: z.enum(["jpeg", "png", "webp"]).default("jpeg"),
    quality: z.number().int().min(1).max(100).default(90),
    maxDimension: z.number().int().min(16).max(20000).optional(),
    /** On when the picture is made smaller, unless said otherwise. */
    sharpen: z.boolean().optional(),
    naming: exportNamingSchema.optional(),
    /** From before there was `naming`. */
    suffix: z.string().max(80).optional(),
  })
  .strict();
// Admission bounds include the current job until rendering and cleanup settle.
export const MAX_PENDING_EXPORT_PHOTOS = MAX_PHOTO_BATCH_SIZE;
export const MAX_PENDING_EXPORT_JOBS = 100;
export const MAX_EXPORT_HISTORY_JOBS = 100;
export const MAX_EXPORT_HISTORY_PHOTOS = MAX_PHOTO_BATCH_SIZE;
/** Reading and writing files use one core each; rendering uses them all. */
const EXPORT_AT_ONCE = 2;
const LOST = "the original is not where it was";

type QueuedExport = {
  job: ExportJob;
  photos: Photo[];
  options: z.infer<typeof exportSchema>;
  directory: string;
};

export class ExportManager {
  private queue: QueuedExport[] = [];
  private current?: QueuedExport;
  private pendingPhotos = 0;
  private draining?: Promise<void>;
  constructor(
    private service: PhotoService,
    private engine: Pick<PhotoEngine, "encode">,
    /** Whether the original is still where the photo says, and still that photo. */
    private holds: (photo: Photo) => Promise<boolean>,
  ) {}
  async start(input: z.input<typeof exportSchema>) {
    const opts = exportSchema.parse(input);
    const directory = await realpath(opts.directory);
    if (!(await stat(directory)).isDirectory())
      throw new Error("INVALID_DIRECTORY: Choose a folder");
    const ids = [...new Set(opts.ids)];
    if (
      this.queue.length + (this.current ? 1 : 0) >= MAX_PENDING_EXPORT_JOBS ||
      this.pendingPhotos + ids.length > MAX_PENDING_EXPORT_PHOTOS
    )
      throw new Error(
        "QUEUE_FULL: Export queue is full. Wait for exports to finish or cancel a queued batch, then try again.",
      );
    // No await separates the capacity check, snapshot capture and admission.
    const photos = this.service.photosByIds(ids);
    const job: ExportJob = {
      id: randomUUID(),
      status: "queued",
      total: photos.length,
      done: 0,
      outputs: [],
      errors: [],
      createdAt: new Date().toISOString(),
    };
    this.service.jobs.unshift(job);
    this.queue.push({ job, photos, options: opts, directory });
    this.pendingPhotos += photos.length;
    const result = structuredClone(job);
    this.service.emit("change", { kind: "jobs" });
    this.draining ??= Promise.resolve().then(() => this.drain());
    return result;
  }
  private async drain() {
    try {
      while ((this.current = this.queue.shift())) {
        const entry = this.current;
        try {
          await this.run(entry);
        } finally {
          this.pendingPhotos -= entry.photos.length;
          this.current = undefined;
          this.pruneHistory();
          this.service.emit("change", { kind: "jobs" });
        }
      }
    } finally {
      this.draining = undefined;
    }
  }
  private async run({ job, photos, options: opts, directory }: QueuedExport) {
    job.status = "running";
    this.service.emit("change", { kind: "jobs" });
    const cancelled = () => (job.status as string) === "cancelled";
    // Decided for all of them at once, so that one that fails leaves its number unused.
    const taken = await readdir(directory).catch(() => []);
    const names = exportNames(photos, opts.naming ?? readExportNaming(opts.suffix), opts.format, taken);
    await each(photos.entries(), EXPORT_AT_ONCE, async ([i, photo]) => {
      let temp: string | undefined;
      try {
        // The edits are those of the moment Export was pressed; the file may have moved since.
        const original = this.service.has(photo.id) ? this.service.photo(photo.id) : photo;
        if (!(await this.holds(original))) throw new Error(LOST);
        const data = await this.engine.encode({
          path: original.path,
          recipe: photo.recipe,
          format: opts.format,
          quality: opts.quality,
          ...(opts.maxDimension && { maxEdge: opts.maxDimension }),
          sharpen: opts.sharpen ?? opts.maxDimension !== undefined,
          priority: "background",
        });
        if (cancelled()) return;
        temp = path.join(directory, `.lumaflux-${randomUUID()}.tmp`);
        await writeFile(temp, data, { flag: "wx" });
        // Only a file that came since makes another name necessary.
        const { name, ext } = path.parse(names[i]!);
        let saved = false;
        for (let n = 0; n < 10000; n++) {
          if (cancelled()) return;
          const dest = path.join(directory, `${name}${n ? `-${n}` : ""}${ext}`);
          try {
            await placeWithoutOverwrite(temp, dest);
            job.outputs.push(dest);
            saved = true;
            break;
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
          }
        }
        if (!saved) throw new Error("Too many filename collisions");
      } catch (e) {
        job.errors.push({ id: photo.id, message: `${photo.name}: ${(e as NodeJS.ErrnoException).code === "ENOENT" ? LOST : (e as Error).message}` });
      } finally {
        if (temp) await unlink(temp).catch(() => {});
      }
      job.done++;
      this.service.emit("change", { kind: "jobs" });
    }, cancelled);
    if (!cancelled())
      job.status = job.errors.length === job.total ? "failed" : "completed";
  }
  private pruneHistory() {
    let jobs = 0;
    let photos = 0;
    let full = false;
    const retained = this.service.jobs.filter((job) => {
      if (
        job === this.current?.job ||
        job.status === "queued" ||
        job.status === "running"
      )
        return true;
      // Keep the newest submitted terminal jobs as a contiguous history prefix.
      if (
        full ||
        jobs >= MAX_EXPORT_HISTORY_JOBS ||
        photos + job.total > MAX_EXPORT_HISTORY_PHOTOS
      ) {
        full = true;
        return false;
      }
      jobs++;
      photos += job.total;
      return true;
    });
    this.service.jobs.splice(0, this.service.jobs.length, ...retained);
  }
  get(id: string) {
    const job = this.service.jobs.find((j) => j.id === id);
    if (!job) throw new Error("NOT_FOUND: Export job");
    return structuredClone(job);
  }
  cancel(id: string) {
    const job = this.service.jobs.find((j) => j.id === id);
    if (!job) throw new Error("NOT_FOUND: Export job");
    if (job.status === "queued" || job.status === "running") {
      job.status = "cancelled";
      const queued = this.queue.findIndex((entry) => entry.job === job);
      if (queued !== -1) {
        const [entry] = this.queue.splice(queued, 1);
        this.pendingPhotos -= entry!.photos.length;
      }
      this.pruneHistory();
      this.service.emit("change", { kind: "jobs" });
    }
    return structuredClone(job);
  }
  busy() {
    return this.service.jobs.some((job) => job.status === "running" || job.status === "queued");
  }
  cancelAll() {
    // Cancellation may evict terminal history, so iterate a detached job list.
    for (const job of [...this.service.jobs])
      if (job.status === "queued" || job.status === "running") this.cancel(job.id);
  }
  async idle() {
    await this.draining;
  }
}
