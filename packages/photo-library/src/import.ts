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
/** Folder names cameras give; the date says more. */
const CAMERA_FOLDER = /^(dcim|\d{3}[a-z0-9_]{5})$/i;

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

/**
 * Brings photos in. An import is noted before it starts and forgotten when it
 * is over, so one cut short goes on later, into the same shoot.
 */
export class Importer {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly cancelled = new Set<string>();
  private closing = false;
  private leave = () => {};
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
  /** The one at work. */
  progress() {
    const [now] = this.service.importing.values();
    return now?.total ? { ...now } : null;
  }
  /** Stops all imports, or one. What has arrived stays; the rest is given up. */
  cancel(id?: string) {
    for (const one of id ? [id] : this.service.importing.keys()) this.cancelled.add(one);
  }
  /** Stops for a quit. What is left goes on at the next start. */
  async close() {
    this.closing = true;
    this.leave();
    await this.idle();
  }

  /** Imports run one after another. `signal` stops this one alone. */
  run(request: ImportRequest, source = "UI", signal?: AbortSignal): Promise<ImportResult> {
    if (request.shootId) this.service.shoot(request.shootId);
    const id = randomUUID();
    return this.queue(id, { done: 0, total: 0 }, this.note(id, request), (note) => this.read(note, request, source, signal));
  }
  /** Goes on with an unfinished import. */
  async continue(id: string, source = "UI"): Promise<ImportResult> {
    const note = this.service.unfinishedImports().find((one) => one.id === id);
    if (!note) throw new Error("NOT_FOUND: This import is over");
    if (this.service.importing.has(id)) throw new Error("BUSY: This import is already running");
    return this.queue(id, { done: note.done, total: note.total }, Promise.resolve(note), async () => {
      if ((await awayOf(note.paths)).length === note.paths.length) throw new Error(`SOURCE_AWAY: ${note.folder} cannot be reached`);
      return this.read(note, note, source);
    });
  }
  /** Goes on with what an earlier session left, where it can be reached. */
  resume() {
    for (const { id } of this.service.unfinishedImports())
      if (!this.service.importing.has(id))
        void this.continue(id).catch((error: Error) => { if (!error.message.startsWith("SOURCE_AWAY")) console.error("Import could not go on:", error.message); });
  }

  private queue(id: string, progress: { done: number; total: number }, noted: Promise<ImportNote | null>, read: (note: ImportNote | null) => Promise<ImportResult>) {
    this.service.importing.set(id, progress);
    const run = Promise.all([noted, this.tail]).then(([note]) => read(note)).finally(() => {
      this.service.importing.delete(id);
      this.cancelled.delete(id);
      this.tell();
    });
    this.tail = run.catch(() => {});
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
    const note: ImportNote = {
      id, paths, folder, ...(name?.trim() && { name: name.trim() }),
      shootId: shootId ?? (name ? null : (covered.find((old) => old.shootId)?.shootId ?? null)),
      startedAt: new Date().toISOString(), done: 0, total: 0,
    };
    await this.service.noteImport(note, covered.map((old) => old.id));
    return note;
  }

  private async read(note: ImportNote | null, request: Pick<ImportNote, "paths" | "name">, source: string, signal?: AbortSignal): Promise<ImportResult> {
    const id = note?.id ?? randomUUID();
    const given = () => this.cancelled.has(id) || signal?.aborted === true;
    const stopped = () => this.closing || given();
    const { candidates, errors } = await collectImportCandidates(request.paths, stopped);
    const unread = errors.length;
    const known = new Originals(this.service.allPhotos());
    const result: ImportResult = { shootId: note?.shootId ?? null, imported: [], found: [], already: [], errors };
    const folder = candidates.some((file) => /[\\/]dcim[\\/]/i.test(file)) ? null : await eventFolder(note?.paths ?? []);
    const name = request.name?.trim();
    // Undefined when it was removed while this import waited.
    let shoot: Shoot | undefined = this.service.state().shoots.find((one) => one.id === note?.shootId);
    // Photos of this import that a person has removed since it began stay out.
    const removed = note?.done ? this.service.removedSince(note.startedAt) : new Set<string>();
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
     * The shoot the new photos belong to: the one that came from this folder, or the one of the photos already
     * here if all new ones were taken close to it. Null for a new one, undefined while too few files are read to tell.
     */
    const home = (): Shoot | null | undefined => {
      const all = done === candidates.length || given();
      if (undecided && !all) return undefined;
      const from = reused || note?.paths.length !== 1 ? undefined : this.shootFrom(note.paths[0]!, folder !== null);
      const ids = new Set([...result.found, ...result.already].flatMap((one) => (this.service.has(one) ? this.service.photo(one).shootId : [])));
      const one = from ?? (ids.size === 1 ? this.service.state().shoots.find((shoot) => ids.has(shoot.id)) : undefined);
      if (!one || (name && one.name !== name)) return null;
      if (from) return from;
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
        if (shoot) result.joined = shoot.name;
        else shoot = { ...newShoot(name || (folder ? path.basename(folder) : dateName(waiting[0]!.capturedAt))), ...(folder && { folder }) };
      }
      const batch = waiting, lost = replaced, at = progress.done;
      waiting = [];
      replaced = new Map();
      adding = adding.then(async () => {
        if (lost.size) await this.service.learn(lost.keys(), (photo) => (photo.missing || photo.path !== lost.get(photo.id) ? null : { missing: true }));
        if (!batch.length) return;
        const first = !result.imported.length, into = shoot!;
        // A shoot removed while photos were still arriving comes back with them.
        await this.service.add(batch.map((photo) => ({ ...photo, shootId: into.id })), into, { source, import: { id, done: at }, ...(first && { action: `Import into ${into.name}` }) });
        result.shootId = into.id;
        result.imported.push(...batch.map((photo) => photo.id));
        this.onAdded();
      });
      return adding;
    };
    // Files being read when the app quits are left for the next start: the engine may take seconds for them.
    const left = new Promise<void>((resolve) => (this.leave = resolve));
    const take = async (file: string) => {
      try {
        if (removed.has(file)) return;
        const info = await stat(file);
        const original = { path: file, name: path.basename(file), size: info.size, modifiedAt: info.mtime.toISOString() };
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
        if (!this.closing) {
          progress.done = Math.max(progress.done, ++done);
          if (likely.has(file)) undecided--;
          if (Date.now() - lastTry >= ADD_EVERY_MS) {
            lastTry = Date.now();
            if (shoot || home() !== undefined) void add().catch(() => {});
          }
        }
      }
    };
    await each([...maybe, ...candidates.filter((file) => !likely.has(file))], READ_AT_ONCE, (file) => Promise.race([take(file), left]), stopped);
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
  /** The shoot that came from this folder or from one around it; of several, the one with the closest folder. */
  private shootFrom(folder: string, isEvent: boolean): Shoot | undefined {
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
    return closest?.shoot;
  }
}
