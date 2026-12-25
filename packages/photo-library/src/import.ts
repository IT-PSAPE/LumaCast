import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isInside, sharedFolder } from "@lumacast/photo-model";
import type { PhotoEngine } from "@lumacast/photo-imaging";
import { onCard } from "./card.js";
import type { ImportNote } from "./catalog-schema.js";
import type { CopyFolder } from "./copy-folder.js";
import { ImportReading, awayOf, type ImportResult } from "./import-reading.js";
import { collectImportCandidates } from "./import-scan.js";
import type { PhotoService } from "./service.js";

export type ImportRequest = { paths: string[]; shootId?: string; name?: string };

/** An import at work, or waiting for its turn. */
export type Job = {
  readonly id: string;
  /** Where its photos go, as far as that is known. */
  shootId: string | null;
  /** Given up by a person. */
  stopped: boolean;
  /** Ends the reading now. */
  leave: () => void;
  /** Settles when it has ended, however that was. */
  over: Promise<unknown>;
  /** What stopped it still has to do; the next import waits for that too. */
  readonly after: Promise<unknown>[];
};

/**
 * Brings photos in, one import at a time. An import is noted before it starts and forgotten when it
 * is over, so one cut short goes on later, into the same shoot.
 */
export class Importer {
  /** In the order they run; the first is at work. */
  private readonly jobs = new Map<string, Job>();
  private last: Promise<unknown> = Promise.resolve();
  private closing = false;
  constructor(
    private readonly service: PhotoService,
    private readonly engine: Pick<PhotoEngine, "inspect">,
    private readonly copyFolder: CopyFolder,
    /** Tells the rest of the app that photos arrived. */
    private readonly onAdded: () => void = () => {},
  ) {}

  /** Resolves when no import is going on. */
  async idle() {
    await this.last;
  }
  /** The one at work. */
  progress() {
    const [now] = this.service.importing.values();
    return now?.total ? { ...now } : null;
  }
  /** Stops all imports, or one. What has arrived stays; the rest is given up. */
  cancel(id?: string) {
    for (const job of this.jobs.values()) if (!id || job.id === id) this.giveUp(job);
  }
  /** Stops one, then takes it back, or whatever `act` does, before the next one looks at the library. */
  stop<T>(id: string, act: () => Promise<T>): Promise<T> {
    this.cancel(id);
    return this.followedBy(this.jobs.get(id), act);
  }
  /** Stops those that bring photos into this shoot, then removes it. */
  stopInto<T>(shootId: string, act: () => Promise<T>): Promise<T> {
    const [now] = this.jobs.values();
    for (const job of this.jobs.values()) if (job.shootId === shootId) this.giveUp(job);
    return this.followedBy(now?.stopped ? now : undefined, act);
  }
  private followedBy<T>(job: Job | undefined, act: () => Promise<T>): Promise<T> {
    if (!job) return act();
    const acted = job.over.then(act);
    job.after.push(acted.catch(() => {}));
    return acted;
  }
  private giveUp(job: Job) {
    job.stopped = true;
    job.leave();
  }
  /** Stops for a quit. What is left goes on at the next start. */
  async close() {
    this.closing = true;
    for (const job of this.jobs.values()) job.leave();
    await this.idle();
  }

  /** Imports run one after another. `signal` stops this one alone. */
  run(request: ImportRequest, source = "UI", signal?: AbortSignal): Promise<ImportResult> {
    if (request.shootId) this.service.shoot(request.shootId);
    const id = randomUUID();
    const run = this.enter(id, { done: 0, total: 0, shootId: request.shootId ?? null }, this.note(id, request), async (job, note) => {
      // What was away when it was asked for may be back.
      note ??= await this.note(id, request);
      if (note) return this.read(job, note, source);
      const { errors } = await collectImportCandidates(request.paths);
      return { shootId: null, imported: [], found: [], already: [], errors };
    });
    const stop = () => this.cancel(id);
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
    return run.finally(() => signal?.removeEventListener("abort", stop));
  }
  /** Goes on with an unfinished import. */
  async continue(id: string, source = "UI"): Promise<ImportResult> {
    const note = this.service.unfinishedImports().find((one) => one.id === id);
    if (!note) throw new Error("NOT_FOUND: This import is over");
    if (this.service.importing.has(id)) throw new Error("BUSY: This import is already running");
    return this.enter(id, note, Promise.resolve(note), async (job) => {
      if ((await awayOf(note)).length === note.paths.length) throw new Error(`SOURCE_AWAY: ${note.folder} cannot be reached`);
      return this.read(job, note, source);
    });
  }
  /** Goes on with what an earlier session left, where it can be reached. */
  resume() {
    for (const { id } of this.service.unfinishedImports())
      if (!this.service.importing.has(id))
        void this.continue(id).catch((error: Error) => { if (!error.message.startsWith("SOURCE_AWAY")) console.error("Import could not go on:", error.message); });
  }

  /** The only way in and out: an import starts when all before it have ended, and every ending passes here. */
  private enter(id: string, { done, total, shootId }: Pick<ImportNote, "done" | "total" | "shootId">, noted: Promise<ImportNote | null>, read: (job: Job, note: ImportNote | null) => Promise<ImportResult>) {
    const job: Job = { id, shootId, stopped: false, leave: () => {}, over: this.last, after: [] };
    this.jobs.set(id, job);
    this.service.importing.set(id, { done, total });
    // A failure to note it is told when its turn comes.
    noted.then((note) => (job.shootId ??= note?.shootId ?? null), () => {});
    const run = this.last.then(async () => read(job, await noted)).finally(() => {
      this.jobs.delete(id);
      this.service.importing.delete(id);
      this.tell();
    });
    job.over = run.catch(() => {});
    this.last = job.over.then(() => Promise.all(job.after));
    this.tell();
    return run;
  }
  private tell() {
    this.service.emit("change", { kind: "jobs" });
  }

  /** Writes down what is to be read. It takes over from unfinished imports of the same files. Null when none of it is there. */
  private async note(id: string, { paths: given, shootId, name }: ImportRequest): Promise<ImportNote | null> {
    const real = await Promise.all(given.map((file) => realpath(file).catch(() => null)));
    if (real.every((file) => file === null)) return null;
    const paths = real.map((file, i) => file ?? path.resolve(given[i]!));
    const covered = this.service.unfinishedImports().filter((old) => !this.service.importing.has(old.id) && old.paths.every((file) => paths.some((mine) => isInside(file, mine))));
    const [only] = paths;
    const folder = paths.length === 1 && (await stat(only!).then((info) => info.isDirectory(), () => false)) ? only! : sharedFolder(paths.map((file) => path.dirname(file)));
    const cards = await onCard(paths);
    const before = name ? undefined : covered.find((old) => old.shootId);
    const note: ImportNote = {
      id, paths, folder, ...(name?.trim() && { name: name.trim() }),
      shootId: shootId ?? before?.shootId ?? null, ...((shootId || before?.chosen) && { chosen: true }), ...(cards.length && { cards }),
      startedAt: new Date().toISOString(), done: 0, total: 0,
    };
    await this.service.noteImport(note, covered.map((old) => old.id));
    return note;
  }

  private read(job: Job, note: ImportNote, source: string): Promise<ImportResult> {
    const { service, engine, onAdded } = this;
    return new ImportReading({ service, engine, onAdded, copyFolder: this.copyFolder.get(), job, note, source, closing: () => this.closing }).run();
  }
}
