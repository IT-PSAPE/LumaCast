import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isInside, isRawFile, sharedFolder, startingRecipe, type Photo, type Shoot } from "@lumacast/photo-model";
import { matchLensProfile, type PhotoEngine } from "@lumacast/photo-imaging";
import type { ImportNote } from "./catalog-schema.js";
import { each } from "./each.js";
import { Originals, sameInPlace } from "./identity.js";
import { collectImportCandidates, isImage, type ImportError } from "./import-scan.js";
import type { PhotoService } from "./service.js";
import { newShoot, takenAt } from "./shoots.js";

export type ImportRequest = { paths: string[]; shootId?: string; name?: string };
export type ImportResult = {
  shootId: string | null;
  imported: string[];
  found: string[];
  already: string[];
  errors: ImportError[];
  /** The name of the shoot that was here before and that the new photos went to, when the request named none. */
  joined?: string;
  /** Stopped before every file was read. */
  cancelled?: true;
  /** The source went away before every file was read. The import waits in the list of imports. */
  unfinished?: true;
};

const READ_AT_ONCE = 6;
/** Photos are added this often while the rest are read, so culling can start. */
const ADD_EVERY_MS = 250;
/** Photos of a card that is not emptied belong to a shoot on it only when taken this close to one of its photos. */
const SAME_EVENT_MS = 12 * 3600_000;
/** Folder names cameras give; the date says more. A person's 20261225 is none. */
const CAMERA_FOLDER = /^(dcim|(?!20\d{6})\d{3}[a-z0-9_]{5})$/i;

const dateName = (iso: string | null) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(iso ? new Date(iso) : new Date());

const there = (file: string) => stat(file).then(() => true, () => false);
/** The folder an import is of, or null for several, for loose files and for a card, whose folders are used again and again. */
async function eventFolder(paths: readonly string[]): Promise<string | null> {
  const [folder] = paths;
  if (paths.length !== 1 || !(await stat(folder!).then((s) => s.isDirectory(), () => false))) return null;
  return path.basename(folder!) && !CAMERA_FOLDER.test(path.basename(folder!)) ? folder! : null;
}
/** What cannot be reached now but may come back with its drive. A file gone from a folder that is there was deleted. */
async function awayOf(paths: readonly string[]): Promise<string[]> {
  const away = await Promise.all(paths.map(async (file) => !(await there(file)) && !(isImage(file) && (await there(path.dirname(file))))));
  return paths.filter((_, i) => away[i]);
}

/** An import at work, or waiting for its turn. */
type Job = {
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
    return this.enter(id, { done: 0, total: 0, shootId: request.shootId ?? null }, this.note(id, request), (job, note) => this.read(job, note, request, source, signal));
  }
  /** Goes on with an unfinished import. */
  async continue(id: string, source = "UI"): Promise<ImportResult> {
    const note = this.service.unfinishedImports().find((one) => one.id === id);
    if (!note) throw new Error("NOT_FOUND: This import is over");
    if (this.service.importing.has(id)) throw new Error("BUSY: This import is already running");
    return this.enter(id, note, Promise.resolve(note), async (job) => {
      if ((await awayOf(note.paths)).length === note.paths.length) throw new Error(`SOURCE_AWAY: ${note.folder} cannot be reached`);
      return this.read(job, note, note, source);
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

  /** Writes down what is to be read. It takes over from unfinished imports of the same files. Null when nothing is there. */
  private async note(id: string, { paths: given, shootId, name }: ImportRequest): Promise<ImportNote | null> {
    const paths = (await Promise.all(given.map((file) => realpath(file).catch(() => null)))).filter((file) => file !== null);
    if (!paths.length) return null;
    const covered = this.service.unfinishedImports().filter((old) => !this.service.importing.has(old.id) && old.paths.every((file) => paths.some((mine) => isInside(file, mine))));
    const [only] = paths;
    const folder = paths.length === 1 && (await stat(only!)).isDirectory() ? only! : sharedFolder(paths.map((file) => path.dirname(file)));
    const before = name ? undefined : covered.find((old) => old.shootId);
    const note: ImportNote = {
      id, paths, folder, ...(name?.trim() && { name: name.trim() }),
      shootId: shootId ?? before?.shootId ?? null, ...((shootId || before?.chosen) && { chosen: true }),
      startedAt: new Date().toISOString(), done: 0, total: 0,
    };
    await this.service.noteImport(note, covered.map((old) => old.id));
    return note;
  }

  private async read(job: Job, note: ImportNote | null, request: Pick<ImportNote, "paths" | "name">, source: string, signal?: AbortSignal): Promise<ImportResult> {
    const { id } = job;
    const given = () => job.stopped || signal?.aborted === true;
    const stopped = () => this.closing || given();
    const { candidates, errors } = await collectImportCandidates(request.paths, stopped);
    const unread = errors.length;
    const known = new Originals(this.service.allPhotos());
    const result: ImportResult = { shootId: note?.shootId ?? null, imported: [], found: [], already: [], errors };
    const isCard = [...candidates, ...(note?.paths ?? [])].some((file) => /[\\/]dcim([\\/]|$)/i.test(file)) || CAMERA_FOLDER.test(path.basename(note?.folder ?? ""));
    const folder = isCard ? null : await eventFolder(note?.paths ?? []);
    // Undefined when it was removed while this import waited.
    const begun: Shoot | undefined = this.service.state().shoots.find((one) => one.id === note?.shootId);
    // A card may hold another event by now, so the shoot it was read into before has to fit.
    let shoot = isCard && !note?.chosen ? undefined : begun;
    const name = begun ? undefined : request.name?.trim();
    // Photos of this import that a person has removed since it began stay out.
    const removed = new Map((note?.done ? this.service.removedSince(note.startedAt) : []).map((photo) => [photo.path, photo]));
    // Files that may be here already are read first: they tell which shoot the others belong to.
    const maybe = candidates.filter((file) => known.at(file).length || known.mayHave(path.basename(file)));
    const likely = new Set(maybe);
    let undecided = maybe.length;
    let reused = false;
    const progress = { done: note?.done ?? 0, total: Math.max(note?.total ?? 0, candidates.length) };
    let done = 0;
    if (!stopped()) {
      this.service.importing.set(id, progress);
      if (progress.total !== note?.total) await this.service.importIsAt(id, { total: progress.total });
    }
    let waiting: Photo[] = [];
    /**
     * The shoot the new photos belong to: the one that came from this very folder; or, if all of them were taken
     * close to it, the one a card was read into before, the one of the photos already here, or the one that came
     * from a folder around this one. Null for a new one, undefined while too few files are read to tell.
     */
    const home = (): Shoot | null | undefined => {
      const all = done === candidates.length || given();
      if (undecided && !all) return undefined;
      if (begun && reused) return null;
      const from = begun || reused || note?.paths.length !== 1 ? undefined : this.shootFrom(note.paths[0]!, folder !== null);
      const ids = new Set([...result.found, ...result.already].flatMap((one) => (this.service.has(one) ? this.service.photo(one).shootId : [])));
      const one = begun ?? (from?.same || !ids.size ? from?.shoot : ids.size === 1 ? this.service.state().shoots.find((shoot) => ids.has(shoot.id)) : undefined);
      if (!one || (name && one.name !== name)) return null;
      if (from?.same) return one;
      const times = this.service.allPhotos().filter((photo) => photo.shootId === one.id).map((photo) => Date.parse(takenAt(photo)));
      const near = (photo: Photo) => times.some((time) => Math.abs(time - Date.parse(takenAt(photo))) <= SAME_EVENT_MS);
      if (!waiting.every(near)) return null;
      return all ? one : undefined;
    };
    /** Photos whose file turned out to be another one: a used memory card. By id, with that path. */
    let replaced = new Map<string, string>();
    let adding: Promise<void> = Promise.resolve();
    let lastTry = 0;
    const add = () => {
      if (!shoot && waiting.length) {
        shoot = home() ?? undefined;
        if (shoot && shoot !== begun) result.joined = shoot.name;
        shoot ??= { ...newShoot(name || (folder ? path.basename(folder) : dateName(waiting[0]!.capturedAt))), ...(folder && { folder }) };
      }
      job.shootId = shoot?.id ?? job.shootId;
      const batch = waiting, lost = replaced, at = progress.done;
      waiting = [];
      replaced = new Map();
      adding = adding.then(async () => {
        if (lost.size) await this.service.learn(lost.keys(), (photo) => (photo.missing || photo.path !== lost.get(photo.id) ? null : { missing: true }));
        if (!batch.length) return;
        const first = !result.imported.length, into = shoot!;
        await this.service.add(batch.map((photo) => ({ ...photo, shootId: into.id })), into, { source, import: { id, done: at }, ...(first && { action: `Import into ${into.name}` }) });
        result.shootId = into.id;
        result.imported.push(...batch.map((photo) => photo.id));
        this.onAdded();
      });
      return adding;
    };
    // Files being read when it is stopped, or the app quits, are left behind: the engine may take seconds for them.
    let left = false;
    const leaving = new Promise<void>((resolve) => {
      job.leave = () => {
        left = true;
        resolve();
      };
    });
    const take = async (file: string) => {
      try {
        const info = await stat(file);
        const original = { path: file, name: path.basename(file), size: info.size, modifiedAt: info.mtime.toISOString() };
        const out = removed.get(file);
        if (out?.size === original.size && out.modifiedAt === original.modifiedAt) return;
        // A file not touched since it was imported need not be read again.
        const untouched = known.at(file).find((photo) => photo.size === original.size && photo.modifiedAt === original.modifiedAt);
        const details = untouched ?? (await this.engine.inspect(file));
        const capturedAt = untouched ? untouched.capturedAt : (details.metadata?.Captured ?? null);
        const match = untouched ?? known.match({ ...original, capturedAt });
        for (const other of known.at(file)) if (!sameInPlace(other, { ...original, capturedAt })) {
          replaced.set(other.id, file);
          reused = true;
        }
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
        if (!left) {
          progress.done = Math.max(progress.done, ++done);
          if (likely.has(file)) undecided--;
          if (Date.now() - lastTry >= ADD_EVERY_MS) {
            lastTry = Date.now();
            if (shoot || home() !== undefined) void add().catch(() => {});
          }
        }
      }
    };
    await each([...maybe, ...candidates.filter((file) => !likely.has(file))], READ_AT_ONCE, (file) => Promise.race([take(file), leaving]), stopped);
    if (this.closing && !shoot && home() === undefined) {
      // Not known yet where they belong, so they are read again at the next start.
      done = Math.max(0, done - waiting.length);
      waiting = [];
    }
    await add();
    if (note) await this.settle(note, result, { candidates: candidates.length, done, unread, total: progress.total, given: given() });
    else if (stopped() && done < candidates.length) result.cancelled = true;
    // Everything was here already: show where.
    const seen = [...result.found, ...result.already].find((id) => this.service.has(id));
    if (!result.imported.length && seen && !note?.shootId) result.shootId = this.service.photo(seen).shootId;
    return result;
  }
  /** Forgets an import that is over, or notes how far it came. */
  private async settle(note: ImportNote, result: ImportResult, end: { candidates: number; done: number; unread: number; total: number; given: boolean }) {
    const { id } = note;
    const early = end.done < end.candidates;
    if (end.given || !this.closing) {
      // Also when it was given up before the folders were read.
      if (end.given && (early || !end.candidates)) result.cancelled = true;
      const away = end.given || !result.errors.length ? [] : await awayOf(note.paths);
      if (!away.length) return this.service.forgetImport(id);
      const lost = (error: ImportError) => away.some((file) => isInside(error.path, file));
      const missed = result.errors.slice(end.unread).filter(lost).length;
      result.errors = result.errors.filter((error) => !lost(error));
      result.unfinished = true;
      return this.service.importIsAt(id, { done: end.done - missed, total: end.total });
    }
    // Closing. Before the folders were read, nothing is known yet.
    if (early) await this.service.importIsAt(id, { done: Math.max(note.done, end.done) });
    else if (end.candidates) await this.service.forgetImport(id);
  }
  /** The shoot that came from this same folder or from one around it; of several, the one with the closest folder. */
  private shootFrom(folder: string, isEvent: boolean): { shoot: Shoot; same: boolean } | undefined {
    const folders = new Map<string, Set<string>>();
    for (const photo of this.service.allPhotos()) {
      const known = folders.get(photo.shootId);
      if (known) known.add(photo.folder);
      else folders.set(photo.shootId, new Set([photo.folder]));
    }
    // Shoots from before this was noted: only the very folder that holds all their photos is sure.
    const origin = ({ id, folder: noted }: Shoot) => noted ?? (isEvent && sharedFolder(folders.get(id) ?? []) === folder ? folder : null);
    let closest: { shoot: Shoot; origin: string } | undefined;
    for (const shoot of this.service.state().shoots) {
      const from = origin(shoot);
      if (from && isInside(folder, from) && from.length > (closest?.origin.length ?? 0)) closest = { shoot, origin: from };
    }
    return closest && { shoot: closest.shoot, same: closest.origin === folder };
  }
}
