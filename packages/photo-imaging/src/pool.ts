import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import path from "node:path";
import { isRawFile, type ImageInfo, type Recipe, type RenderOptions } from "@lumacast/photo-model";
import type { RenderWorkerRequest, RenderWorkerResponse } from "./worker-protocol.js";
type JobBase = {
  id: string;
  filePath: string;
  preferredSlot?: Slot;
  reject: (e: Error) => void;
  attempts: number;
};
type RenderJob = JobBase & {
  kind: "render";
  recipe: Recipe;
  options: RenderOptions;
  resolve: (b: Buffer) => void;
};
type InspectJob = JobBase & {
  kind: "inspect";
  resolve: (info: ImageInfo) => void;
};
type Job = RenderJob | InspectJob;
/** The slice of a worker thread the pool depends on. Injectable for tests. */
export type PoolWorker = Pick<Worker, "on" | "postMessage" | "terminate">;
export type PoolOptions = {
  /** Creates one worker; defaults to a `node:worker_threads` Worker. */
  createWorker?: (entry: URL | string, execArgv: string[]) => PoolWorker;
  /** Crashes tolerated inside `crashWindowMs` before respawning stops. */
  maxCrashes?: number;
  crashWindowMs?: number;
  /** First respawn delay; doubles per recent crash, capped at `maxBackoffMs`. */
  backoffMs?: number;
  maxBackoffMs?: number;
  /**
   * A job running longer than this is failed on its own and its worker is
   * terminated and replaced, so a render hung inside sharp or libraw cannot pin
   * a slot forever. Default 120 s (the RAW decode ceiling). `0` disables.
   */
  jobTimeoutMs?: number;
};
const DEFAULT_MAX_CRASHES = 5;
const DEFAULT_CRASH_WINDOW_MS = 30_000;
const DEFAULT_BACKOFF_MS = 100;
const DEFAULT_MAX_BACKOFF_MS = 5_000;
const DEFAULT_JOB_TIMEOUT_MS = 120_000;
/** A job survives one worker crash; a second means the job itself is the cause. */
const MAX_JOB_ATTEMPTS = 2;
type Slot = {
  worker: PoolWorker;
  job?: Job;
  failed: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
const SOURCE_WORKER_EXTENSIONS = new Set([".ts", ".mts", ".cts"]);
// The compiled worker and its TypeScript source, beside the module that loads it.
const COMPILED_WORKER = "./worker.js";
const SOURCE_WORKER = "./worker.ts";
const SOURCE_LOADER_EXEC_ARGV = ["--require", "tsx/cjs"];
const MISSING_WORKER_MESSAGE =
  `Image worker not found: neither ${COMPILED_WORKER} nor ${SOURCE_WORKER} exists next to this module ` +
  `(looked in ${new URL(".", import.meta.url).pathname}). This happens when the imaging package is ` +
  "bundled without its worker. Pass the built worker entry explicitly, e.g. " +
  "`new RenderPool(2, renderWorkerEntry)`, where renderWorkerEntry comes from " +
  "resolveImagingResources(__dirname).renderWorkerEntry.";
// A TypeScript entry has to be loaded through tsx, whether the package fell back
// to its own source or an app passed a .ts worker explicitly. An emitted .js
// entry runs as-is. The loader is the CommonJS require hook on purpose: the ESM
// `--import tsx` hooks are not applied inside a worker thread on Node 22.13
// (the engines minimum and the CI pin), so the worker failed with "Unknown file
// extension .ts" there while Node 24 masked it with native type stripping.
// `--require tsx/cjs` installs synchronously in the worker on every supported
// Node version.
function isSourceEntry(entry: URL | string): boolean {
  const raw = typeof entry === "string" ? entry : entry.pathname;
  return SOURCE_WORKER_EXTENSIONS.has(
    path.extname(raw.split("?")[0]!.split("#")[0]!),
  );
}
export class RenderPool {
  private slots: Slot[] = [];
  private queue: Job[] = [];
  /** Recent RAW files stay on the worker that already holds their decode. */
  private affinity = new Map<string, Slot>();
  private closed = false;
  private nextJobId = 0;
  private readonly workerEntry: URL | string;
  private readonly needsSourceLoader: boolean;
  private readonly createWorker: NonNullable<PoolOptions["createWorker"]>;
  private readonly maxCrashes: number;
  private readonly crashWindowMs: number;
  private readonly backoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly jobTimeoutMs: number;
  private crashTimes: number[] = [];
  private respawnTimers = new Set<ReturnType<typeof setTimeout>>();
  constructor(
    concurrency = 2,
    workerEntry?: URL | string,
    options: PoolOptions = {},
  ) {
    this.createWorker =
      options.createWorker ??
      ((entry, execArgv) => new Worker(entry, { execArgv }));
    this.maxCrashes = options.maxCrashes ?? DEFAULT_MAX_CRASHES;
    this.crashWindowMs = options.crashWindowMs ?? DEFAULT_CRASH_WINDOW_MS;
    this.backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.jobTimeoutMs = options.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
    // Resolved up front so a misconfigured build fails at construction with an
    // actionable message instead of at the first render, one opaque worker
    // exit at a time.
    this.workerEntry = workerEntry ?? RenderPool.bundledWorkerEntry();
    this.needsSourceLoader = isSourceEntry(this.workerEntry);
    for (let i = 0; i < Math.max(1, Math.min(2, concurrency)); i++)
      this.spawn();
  }
  // Without an explicit entry the package's own worker is used: its compiled
  // form when present, otherwise its TypeScript source through tsx. An app that
  // bundles its own worker passes that entry explicitly instead.
  private static bundledWorkerEntry(): URL {
    const compiled = new URL(COMPILED_WORKER, import.meta.url);
    if (existsSync(compiled)) return compiled;
    const source = new URL(SOURCE_WORKER, import.meta.url);
    if (existsSync(source)) return source;
    throw new Error(MISSING_WORKER_MESSAGE);
  }
  private spawn() {
    const worker = this.createWorker(
      this.workerEntry,
      this.needsSourceLoader ? SOURCE_LOADER_EXEC_ARGV : [],
    );
    const slot: Slot = { worker, failed: false };
    this.slots.push(slot);
    // A dead worker is replaced. Only its own in-flight job is affected (retried
    // once, then failed); the queued backlog is untouched and runs on the
    // replacement. Respawning stops after a crash loop, and only then is the
    // backlog rejected.
    const fail = (error: Error) => {
      if (slot.failed) return;
      slot.failed = true;
      this.clearTimer(slot);
      this.slots = this.slots.filter((s) => s !== slot);
      this.clearAffinity(slot);
      void worker.terminate?.();
      const job = slot.job;
      slot.job = undefined;
      if (this.closed) {
        job?.reject(error);
        return;
      }
      if (job) {
        job.preferredSlot = undefined;
        job.attempts += 1;
        if (job.attempts < MAX_JOB_ATTEMPTS) this.queue.unshift(job);
        else job.reject(error);
      }
      this.scheduleRespawn(error);
      this.drain();
    };
    worker.on("message", (msg: RenderWorkerResponse) => {
      if (msg.type === "ready" || slot.failed || !this.slots.includes(slot))
        return;
      const job = slot.job;
      if (!job) return;
      if (msg.id !== job.id)
        return fail(new Error("Image worker returned a response for the wrong job"));
      if (
        msg.type !== "error" &&
        msg.type !== "inspected" &&
        msg.type !== "rendered"
      )
        return fail(new Error("Image worker returned an unsupported result"));
      if (
        (msg.type === "inspected" && job.kind !== "inspect") ||
        (msg.type === "rendered" && job.kind !== "render")
      )
        return fail(new Error("Image worker returned the wrong result type"));

      this.clearTimer(slot);
      slot.job = undefined;
      if (msg.type === "error") {
        job.reject(new Error(msg.error));
      } else if (msg.type === "inspected" && job.kind === "inspect") {
        this.rememberAffinity(job.filePath, slot);
        job.resolve(msg.info);
      } else if (msg.type === "rendered" && job.kind === "render") {
        this.rememberAffinity(job.filePath, slot);
        // Worker messages are structured-cloned into this thread. Reuse the
        // resulting exact backing store when safe; detach pooled/slab views.
        const { buf } = msg;
        job.resolve(
          buf.buffer instanceof ArrayBuffer &&
            buf.byteOffset === 0 &&
            buf.byteLength === buf.buffer.byteLength
            ? Buffer.from(buf.buffer)
            : Buffer.from(buf),
        );
      }
      this.drain();
    });
    worker.on("error", fail);
    worker.on("exit", (code) => {
      if (!this.closed) fail(new Error(`Image worker stopped (${code})`));
    });
  }
  private clearTimer(slot: Slot) {
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = undefined;
  }
  private rememberAffinity(filePath: string, slot: Slot) {
    if (!isRawFile(filePath) || this.closed || slot.failed) return;
    this.affinity.delete(filePath);
    this.affinity.set(filePath, slot);
    while (this.affinity.size > 32)
      this.affinity.delete(this.affinity.keys().next().value!);
  }
  private clearAffinity(slot: Slot) {
    for (const [filePath, preferred] of this.affinity)
      if (preferred === slot) this.affinity.delete(filePath);
  }
  /**
   * The slot's job ran past the timeout: fail that job alone (it is not retried,
   * a render that hangs once will hang again), kill the worker and replace it.
   * The rest of the queue runs on the replacement.
   */
  private timeOut(slot: Slot) {
    slot.timer = undefined;
    if (slot.failed || this.closed) return;
    slot.failed = true;
    this.slots = this.slots.filter((s) => s !== slot);
    this.clearAffinity(slot);
    void slot.worker.terminate?.();
    const job = slot.job;
    slot.job = undefined;
    const operation = job?.kind === "inspect" ? "inspection" : "render";
    job?.reject(
      new Error(`Image ${operation} timed out after ${Math.round(this.jobTimeoutMs / 1000)} s`),
    );
    this.spawn();
    this.drain();
  }
  private scheduleRespawn(error: Error) {
    const now = Date.now();
    this.crashTimes = this.crashTimes.filter(
      (t) => now - t < this.crashWindowMs,
    );
    this.crashTimes.push(now);
    if (this.crashTimes.length <= this.maxCrashes) {
      const delay = Math.min(
        this.maxBackoffMs,
        this.backoffMs * 2 ** (this.crashTimes.length - 1),
      );
      const timer = setTimeout(() => {
        this.respawnTimers.delete(timer);
        if (this.closed) return;
        this.spawn();
        this.drain();
      }, delay);
      timer.unref?.();
      this.respawnTimers.add(timer);
      return;
    }
    // Crash loop: no replacement. If nothing else can serve the backlog, fail it.
    if (!this.slots.length && !this.respawnTimers.size) {
      const stopped = new Error(
        `Image workers keep crashing (${error.message}). Restart Lumaflux.`,
      );
      for (const job of this.queue) job.reject(stopped);
      this.queue = [];
    }
  }
  private isInteractive(job: Job) {
    return (
      job.kind === "render" &&
      job.options.preview !== undefined &&
      (job.options.maxDimension ?? 1600) > 360
    );
  }
  private enqueue(job: Job) {
    job.preferredSlot = this.affinity.get(job.filePath);
    if (this.isInteractive(job)) {
      const index = this.queue.findIndex((queued) => !this.isInteractive(queued));
      if (index < 0) this.queue.push(job);
      else this.queue.splice(index, 0, job);
    } else this.queue.push(job);
  }
  private drain() {
    let assigned: boolean;
    do {
      assigned = false;
      for (const slot of this.slots) {
        if (slot.job || slot.failed || !this.queue.length) continue;
        const next = this.queue[0]!;
        const preferred = next.preferredSlot;
        // Honor the queue's existing priority/order. A preferred worker only
        // holds the head job when it is free; otherwise any free slot serves it.
        if (
          preferred &&
          preferred !== slot &&
          this.slots.includes(preferred) &&
          !preferred.failed &&
          !preferred.job
        )
          continue;

        const job = this.queue.shift()!;
        slot.job = job;
        if (this.jobTimeoutMs > 0) {
          slot.timer = setTimeout(() => this.timeOut(slot), this.jobTimeoutMs);
          slot.timer.unref?.();
        }
        try {
          const request: RenderWorkerRequest =
            job.kind === "render"
              ? {
                  id: job.id,
                  type: "render",
                  filePath: job.filePath,
                  recipe: job.recipe,
                  options: job.options,
                }
              : { id: job.id, type: "inspect", filePath: job.filePath };
          slot.worker.postMessage(request);
        } catch (e) {
          this.clearTimer(slot);
          slot.job.reject(e as Error);
          slot.job = undefined;
        }
        assigned = true;
      }
    } while (assigned);
  }
  render(
    filePath: string,
    recipe: Recipe,
    options: RenderOptions = {},
  ): Promise<Buffer> {
    if (this.closed)
      return Promise.reject(new Error("Image workers are closed"));
    if (!this.slots.length && !this.respawnTimers.size)
      return Promise.reject(
        new Error("Image workers stopped. Restart Lumaflux."),
      );
    if (this.queue.length >= 256)
      return Promise.reject(
        new Error("Render queue is full; try again shortly"),
      );
    return new Promise((resolve, reject) => {
      const job: RenderJob = {
        id: String(this.nextJobId++),
        kind: "render",
        filePath,
        recipe,
        options,
        resolve,
        reject,
        attempts: 0,
      };
      // Canvas updates must not wait behind a gallery's queued thumbnails or exports.
      this.enqueue(job);
      this.drain();
    });
  }
  inspect(filePath: string): Promise<ImageInfo> {
    if (this.closed)
      return Promise.reject(new Error("Image workers are closed"));
    if (!this.slots.length && !this.respawnTimers.size)
      return Promise.reject(
        new Error("Image workers stopped. Restart Lumaflux."),
      );
    if (this.queue.length >= 256)
      return Promise.reject(
        new Error("Render queue is full; try again shortly"),
      );
    return new Promise((resolve, reject) => {
      const job: InspectJob = {
        id: String(this.nextJobId++),
        kind: "inspect",
        filePath,
        resolve,
        reject,
        attempts: 0,
      };
      this.enqueue(job);
      this.drain();
    });
  }
  async close() {
    this.closed = true;
    this.affinity.clear();
    for (const timer of this.respawnTimers) clearTimeout(timer);
    this.respawnTimers.clear();
    const error = new Error("Image workers closed");
    for (const job of this.queue) job.reject(error);
    this.queue = [];
    for (const slot of this.slots) {
      this.clearTimer(slot);
      slot.job?.reject(error);
      slot.job = undefined;
    }
    await Promise.all(this.slots.map((s) => s.worker.terminate()));
    this.slots = [];
  }
}
