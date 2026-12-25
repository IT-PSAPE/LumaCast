import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isInside, isRawFile, startingRecipe, type Photo, type Shoot } from "@lumacast/photo-model";
import { matchLensProfile, type PhotoEngine } from "@lumacast/photo-imaging";
import { isCameras, onCard, othersOn } from "./card.js";
import type { ImportNote } from "./catalog-schema.js";
import { Copies, folderName, isFull, sameFile } from "./copies.js";
import { there } from "./drives.js";
import { each } from "./each.js";
import { Originals, sameInPlace, type Original } from "./identity.js";
import type { Job } from "./import.js";
import { collectImportCandidates, isImage, type ImportError } from "./import-scan.js";
import type { PhotoService } from "./service.js";
import { newShoot, takenAt } from "./shoots.js";
import { chooseShoot, dateName, shootFrom } from "./which-shoot.js";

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
  /** The source went away, or the disk for the copies is full. The import waits in the list of imports. */
  unfinished?: true;
  diskFull?: true;
  /** The folder copies went to. This and the counts are for memory cards. */
  copiedTo?: string;
  copied?: number;
  /** Photos on the card that are not safely on a disk. */
  notCopied?: number;
  /** Photos outside the chosen folders, videos and recordings, which are only on the card. Known when it was read to the end. */
  otherFiles?: number;
};
type Source = {
  service: PhotoService;
  engine: Pick<PhotoEngine, "inspect">;
  /** Tells the rest of the app that photos arrived. */
  onAdded: () => void;
  /** Where photos of memory cards go, in a folder for each shoot. */
  copyFolder: string;
  job: Job;
  note: ImportNote;
  paths: readonly string[];
  name?: string | undefined;
  source: string;
  closing: () => boolean;
};

const READ_AT_ONCE = 6;
const COPY_AT_ONCE = 3;
/** Photos are added this often while the rest are read, so culling can start. */
const ADD_EVERY_MS = 250;

/** Whether a photo would survive its card. */
const isSafe = async (photo: Photo) => !photo.missing && (await there(photo.path)) && !(await onCard([photo.path])).length;

/** What cannot be reached now but may come back with its drive. A file gone from a folder that is there was deleted. */
export async function awayOf({ paths, cards = [] }: Pick<ImportNote, "paths" | "cards">): Promise<string[]> {
  // The folder a card is mounted on may stay when the card is pulled.
  const inserted = new Set(await onCard(cards)), known = new Set(cards);
  const away = await Promise.all(paths.map(async (file) =>
    (await there(file)) ? known.has(file) && !inserted.has(file) : !(isImage(file) && (await there(path.dirname(file))))));
  return paths.filter((_, i) => away[i]);
}

/** A photo as it arrives. Its shoot is not known yet. */
function newPhoto(original: Original, { width, height, format, metadata }: Awaited<ReturnType<PhotoEngine["inspect"]>>): Photo {
  const raw = isRawFile(original.path);
  return {
    ...original,
    id: randomUUID(),
    folder: path.dirname(original.path),
    width,
    height,
    format,
    ...(metadata && { metadata }),
    importedAt: new Date().toISOString(),
    shootId: "",
    rating: 0,
    flag: null,
    // Cameras correct the lens in their own JPEGs.
    recipe: { ...startingRecipe(raw), ...(raw && { lensProfile: matchLensProfile(metadata ?? {}).profile }) },
    revision: 0,
  };
}
const placed = (file: string) => ({ path: file, name: path.basename(file), folder: path.dirname(file) });

/**
 * One import from beginning to end. Each file is looked at: is it here already? Then the shoot is chosen, and the new
 * photos are added. Those on a memory card are copied first, and added when their copy is complete.
 */
export class ImportReading {
  private readonly result: ImportResult = { shootId: null, imported: [], found: [], already: [], errors: [] };
  private readonly known: Originals;
  /** Photos of this import that a person has removed since it began: they stay out. */
  private readonly out: Originals;
  /** All removed photos: the copy made for one of them is still on the disk. */
  private readonly removed: Originals;
  private readonly cards: ReadonlySet<string>;
  private readonly progress: { done: number; total: number; copying?: true };
  private candidates: string[] = [];
  /** Those that may be here already. They are looked at first: they tell which shoot the others belong to. */
  private maybe = new Set<string>();
  private undecided = 0;
  private looked = 0;
  /** Files that need nothing more. */
  private done = 0;
  /** Photos of the card that are on a disk. */
  private safe = 0;
  /** What made it stop by itself. */
  private failure: "full" | Error | undefined;
  /** Files being read or copied when it stops are left behind: that may take seconds. */
  private left = false;
  private readonly leaving: Promise<void>;
  /** The folder of the event, when the import is of one. */
  private event: string | null = null;
  private begun: Shoot | undefined;
  private shoot: Shoot | undefined;
  /** New photos whose shoot is not known yet. */
  private waiting: Photo[] = [];
  /** Photos whose file turned out to be another one: a used memory card. By id, with that path. */
  private replaced = new Map<string, string>();
  private readonly copies = new Map<string, Promise<Copies>>();
  private adding: Promise<void> = Promise.resolve();
  private lastTry = 0;

  constructor(private readonly from: Source) {
    const { service, note, job } = from;
    this.known = new Originals(service.allPhotos());
    this.out = new Originals(note.done ? service.removedSince(note.startedAt) : []);
    this.removed = new Originals(note.cards?.length ? service.removedSince("") : []);
    this.cards = new Set(note.cards);
    this.progress = { done: note.done, total: note.total, ...(this.cards.size && { copying: true }) };
    this.result.shootId = note.shootId;
    this.leaving = new Promise((resolve) => {
      job.leave = () => {
        this.left = true;
        resolve();
      };
    });
  }

  async run(): Promise<ImportResult> {
    const { service, note } = this.from, { result, stopped } = this;
    const { candidates, errors } = await collectImportCandidates(this.from.paths, stopped);
    this.candidates = candidates;
    result.errors.push(...errors);
    await this.prepare();
    const files = [...this.maybe, ...candidates.filter((file) => !this.maybe.has(file))];
    await each(files, READ_AT_ONCE, (file) => Promise.race([this.look(file), this.leaving]), stopped);
    if (this.from.closing() && !this.shoot && this.choose() === undefined) {
      // Not known yet where they belong, so they are read again at the next start.
      this.done -= this.waiting.filter((photo) => !this.isOnCard(photo.path)).length;
      this.waiting = [];
    }
    await this.add();
    await this.settle(errors.length);
    if (this.failure instanceof Error) throw this.failure;
    // Everything was here already: show where.
    const seen = [...result.found, ...result.already].find((id) => service.has(id));
    if (!result.imported.length && seen && !note.shootId) result.shootId = service.photo(seen).shootId;
    return result;
  }
  private readonly stopped = () => this.from.closing() || this.from.job.stopped || this.failure !== undefined;
  private isOnCard(file: string) {
    return this.cards.has(file) || [...this.cards].some((card) => isInside(file, card));
  }

  private async prepare() {
    const { service, note } = this.from, { candidates, known, progress } = this;
    this.maybe = new Set(candidates.filter((file) => known.at(file).length || known.mayHave(path.basename(file))));
    this.undecided = this.maybe.size;
    // The folders of a camera are used again and again.
    const reused = this.cards.size > 0 || isCameras(note.folder, [...candidates, ...note.paths]), [only] = note.paths;
    if (!reused && note.paths.length === 1 && path.basename(only!) && (await stat(only!).then((info) => info.isDirectory(), () => false))) this.event = only!;
    // Undefined when it was removed while this import waited.
    this.begun = service.state().shoots.find((shoot) => shoot.id === note.shootId);
    // A card may hold another event by now, so the shoot it was read into before has to fit.
    if (note.chosen || !reused) this.shoot = this.begun;
    if (this.stopped()) return;
    progress.total = Math.max(progress.total, candidates.length);
    service.importing.set(note.id, progress);
    if (progress.total !== note.total || note.diskFull) await service.importIsAt(note.id, { total: progress.total, diskFull: false });
  }

  private async look(file: string) {
    let waits = false;
    try {
      waits = await this.identify(file);
    } catch (error) {
      await this.failed(file, error);
    }
    if (this.left) return;
    this.looked++;
    if (this.maybe.has(file)) this.undecided--;
    if (!waits || !this.isOnCard(file)) this.finish();
    if (Date.now() - this.lastTry < ADD_EVERY_MS) return;
    this.lastTry = Date.now();
    if (this.shoot || this.choose() !== undefined) void this.add().catch(() => {});
  }
  private finish() {
    this.progress.done = Math.max(this.progress.done, ++this.done);
  }
  /** What is this file? True for a new photo, which waits for its shoot now. */
  private async identify(file: string): Promise<boolean> {
    const { known } = this, card = this.isOnCard(file);
    const { size, mtime } = await stat(file);
    const original = { path: file, name: path.basename(file), size, modifiedAt: mtime.toISOString() };
    const out = this.out.untouched(original, card);
    if (out) {
      if (card && (await isSafe(out))) this.safe++;
      return false;
    }
    // A file not touched since it was imported need not be read again.
    const untouched = known.untouched(original, card);
    const details = untouched ?? (await this.from.engine.inspect(file));
    if (this.left) return false;
    const dated = { ...original, capturedAt: untouched ? untouched.capturedAt : (details.metadata?.Captured ?? null) };
    for (const other of known.at(file)) if (!sameInPlace(other, dated)) this.replaced.set(other.id, file);
    const match = untouched ?? known.match(dated, card);
    if (match) {
      await this.isHere(match.id, dated);
      return false;
    }
    const photo = newPhoto(dated, { ...details, size });
    known.add(photo);
    this.waiting.push(photo);
    return true;
  }
  /** The library has it. Its original may have moved to this file, or be on a card only. */
  private async isHere(id: string, original: Original) {
    const { service } = this.from, { result } = this, card = this.isOnCard(original.path);
    // Not in the library: a second file of a photo that waits.
    const photo = service.has(id) ? service.photo(id) : undefined;
    const back = photo?.missing === true;
    const copy = card && photo && !(await isSafe(photo));
    const file = copy ? await this.copy({ ...photo, ...original }, service.shoot(photo.shootId)) : original.path;
    if (this.left) return;
    if (copy || back) await service.learn([id], () => ({ ...original, ...placed(file), missing: undefined }));
    if (copy) this.countCopy(file);
    else if (card) this.safe++;
    (back ? result.found : result.already).push(id);
  }
  /** Notes one file that failed, or ends it all when the others would fail as well. */
  private async failed(file: string, error: unknown) {
    if (this.left) return;
    const { message } = error as Error;
    if (!isFull(error) && !message.startsWith("COPY_FOLDER")) return void this.result.errors.push({ path: file, message });
    this.failure = isFull(error) ? "full" : (error as Error);
    this.from.job.leave();
  }

  /** The shoot the new ones belong to, see `chooseShoot`. */
  private choose() {
    const { service, note, name } = this.from, { begun, result } = this;
    const photos = service.allPhotos(), { shoots } = service.state();
    const here = new Set([...result.found, ...result.already].flatMap((id) => (service.has(id) ? service.photo(id).shootId : [])));
    const time = (photo: Photo) => Date.parse(takenAt(photo));
    return chooseShoot({
      begun,
      from: begun || note.paths.length !== 1 ? undefined : shootFrom(note.paths[0]!, this.event !== null, shoots, photos),
      here: shoots.filter((shoot) => here.has(shoot.id)),
      name: begun ? undefined : name?.trim(),
      taken: this.waiting.map(time),
      takenIn: (shoot) => photos.filter((photo) => photo.shootId === shoot.id).map(time),
      hereKnown: !this.undecided,
      allRead: this.looked === this.candidates.length || this.from.job.stopped || this.failure !== undefined,
    });
  }
  private create(): Shoot {
    const name = (this.begun ? undefined : this.from.name?.trim()) || (this.event ? path.basename(this.event) : dateName(this.waiting.map(takenAt).sort()[0]!));
    return { ...newShoot(name), ...(this.event && { folder: this.event }) };
  }

  /** Adds what waits, after what was to be added before. */
  private add(): Promise<void> {
    const { service, job } = this.from;
    if (!this.shoot && this.waiting.length) {
      const old = this.choose();
      if (old && old !== this.begun) this.result.joined = old.name;
      this.shoot = old ?? this.create();
    }
    job.shootId = this.shoot?.id ?? job.shootId;
    const { waiting, replaced, shoot } = this, { done } = this.progress;
    this.waiting = [];
    this.replaced = new Map();
    this.adding = this.adding.then(async () => {
      if (replaced.size) await service.learn(replaced.keys(), (photo) => (photo.missing || photo.path !== replaced.get(photo.id) ? null : { missing: true }));
      const onCard = waiting.filter((photo) => this.isOnCard(photo.path)), others = waiting.filter((photo) => !onCard.includes(photo));
      if (others.length) await this.save(others, shoot!, done);
      if (onCard.length) await this.saveCopies(onCard, shoot!);
    });
    return this.adding;
  }
  private async save(photos: Photo[], shoot: Shoot, done: number) {
    const { service, note, source, onAdded } = this.from, { result } = this;
    const ids = await service.add(photos.map((photo) => ({ ...photo, shootId: shoot.id })), shoot, {
      source, import: { id: note.id, done }, ...(!result.imported.length && { action: `Import into ${shoot.name}` }),
    });
    const isNew = (id: string, i: number) => id === photos[i]!.id;
    result.imported.push(...ids.filter(isNew));
    // These came back into the library in the meantime.
    result.already.push(...ids.filter((id, i) => !isNew(id, i)));
    if (result.imported.length) result.shootId = shoot.id;
    onAdded();
  }

  /** Copies photos of a card and adds them as they are done. */
  private async saveCopies(photos: Photo[], shoot: Shoot) {
    let ready: Photo[] = [], last = Date.now(), saving: Promise<void> = Promise.resolve();
    const save = () => {
      const batch = ready, { done } = this.progress;
      ready = [];
      last = Date.now();
      saving = saving.then(() => (batch.length ? this.save(batch, shoot, done) : undefined));
      // Told at the end.
      saving.catch(() => {});
    };
    const bring = async (photo: Photo) => {
      try {
        const file = await this.copy(photo, shoot);
        if (this.left) return;
        ready.push({ ...photo, ...placed(file) });
        this.countCopy(file);
      } catch (error) {
        await this.failed(photo.path, error);
      }
      if (this.left) return;
      this.finish();
      if (Date.now() - last >= ADD_EVERY_MS) save();
    };
    await each(photos, COPY_AT_ONCE, (photo) => Promise.race([bring(photo), this.leaving]), this.stopped);
    save();
    await saving;
  }
  private countCopy(file: string) {
    this.safe++;
    this.result.copied = (this.result.copied ?? 0) + 1;
    this.result.copiedTo = path.dirname(file);
  }
  /** Where the copy of a photo is, made now unless one is here from before. */
  private async copy(photo: Photo, shoot: Shoot): Promise<string> {
    const before = this.removed.untouched(photo, true) ?? this.removed.match(photo, true);
    if (before && (await isSafe({ ...before, missing: undefined })) && (await sameFile(photo.path, before.path))) return before.path;
    let copies = this.copies.get(shoot.id);
    if (!copies) this.copies.set(shoot.id, (copies = this.folderOf(shoot).then((folder) => Copies.into(folder, () => this.left))));
    const { folder } = await copies;
    const file = await (await copies).take(photo.path).catch(async (error: unknown) => {
      if (!(await there(folder))) throw new Error(`COPY_FOLDER: ${folder} cannot be reached`, { cause: error });
      throw error;
    });
    // A new shoot, which is not in the library before its first photo.
    if (!this.from.service.state().shoots.some(({ id }) => id === shoot.id)) shoot.folder ??= folder;
    return file;
  }
  /** A shoot that was renamed keeps the folder it has. */
  private async folderOf(shoot: Shoot): Promise<string> {
    const { copyFolder } = this.from, real = await realpath(copyFolder).catch(() => copyFolder);
    return shoot.folder && path.dirname(shoot.folder) === real ? shoot.folder : path.join(copyFolder, folderName(shoot.name));
  }

  /** Forgets the import when it is over, or notes how far it came. */
  private async settle(unread: number) {
    const { service, note, job, closing } = this.from, { result, candidates, done, failure } = this;
    const early = done < candidates.length;
    if (this.cards.size) {
      result.copied ??= 0;
      result.notCopied = candidates.filter((file) => this.isOnCard(file)).length - this.safe;
    }
    if (closing() && !job.stopped && !failure) {
      // Before the folders were read, nothing is known yet.
      if (early) await service.importIsAt(note.id, { done: Math.max(note.done, done) });
      else if (candidates.length) await service.forgetImport(note.id);
      return;
    }
    // Also when it was given up before the folders were read.
    if (job.stopped && (early || !candidates.length)) result.cancelled = true;
    const away = job.stopped || !result.errors.length ? [] : await awayOf(note);
    if (!away.length && (job.stopped || !failure)) {
      if (this.cards.size && !early) result.otherFiles = await othersOn(note.cards!, new Set(candidates));
      return service.forgetImport(note.id);
    }
    const lost = (error: ImportError) => away.some((file) => isInside(error.path, file));
    const missed = result.errors.slice(unread).filter(lost).length;
    result.errors = result.errors.filter((error) => !lost(error));
    result.unfinished = true;
    if (failure === "full") result.diskFull = true;
    await service.importIsAt(note.id, { done: done - missed, total: this.progress.total, diskFull: failure === "full" });
  }
}
