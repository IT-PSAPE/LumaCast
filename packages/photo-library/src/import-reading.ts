import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isInside, isRawFile, startingRecipe, type Photo, type Shoot } from "@lumacast/photo-model";
import { matchLensProfile, type PhotoEngine } from "@lumacast/photo-imaging";
import { goesWith, isCameras, locate, onCard, type Card } from "./card.js";
import type { ImportNote } from "./catalog-schema.js";
import { Copies, folderName, isFull } from "./copies.js";
import { there } from "./drives.js";
import { each } from "./each.js";
import { Originals, sameInPlace, type Original } from "./identity.js";
import type { Job } from "./import.js";
import { collectImportCandidates, isImage, type ImportError } from "./import-scan.js";
import { onlyOnCards } from "./only-on-cards.js";
import { compare, sameFile } from "./same-file.js";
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
  /** Everything else that is only on the card. Missing on any doubt, see `onlyOnCards`. */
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
  source: string;
  closing: () => boolean;
};

const READ_AT_ONCE = 6;
const COPY_AT_ONCE = 3;
/** Photos are added this often while the rest are read, so culling can start. */
const ADD_EVERY_MS = 250;

/** A photo of the library that a file on a card is. `other`: somebody has changed its file since. */
type Found = { photo: Photo; how: "same" | "damaged" | "gone" | "other" };
/** Memory cards keep times to two seconds. */
const sameTime = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) <= 2000;
const sameCard = (a: Card | null | undefined, b: Card | null | undefined) => a?.root === b?.root && a?.drive === b?.drive && a?.whole === b?.whole;
/** Deleted, and not away with its drive. */
const isDeleted = async (file: string) => isImage(file) && !(await there(file)) && (await there(path.dirname(file)));

/** What cannot be reached now but may come back with its drive. A file gone from a folder that is there was deleted. */
export async function awayOf({ paths, cards = [] }: Pick<ImportNote, "paths" | "cards">): Promise<string[]> {
  // The folder a card is mounted on may stay when the card is pulled.
  const inserted = new Set(await onCard(cards)), known = new Set(cards);
  const away = await Promise.all(paths.map(async (file) =>
    (await there(file)) ? known.has(file) && !inserted.has(file) : !(await isDeleted(file))));
  return paths.filter((_, i) => away[i]);
}

const asFound = (photo: Photo | null | undefined): Found | undefined => (photo ? { photo, how: "same" } : undefined);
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
  private removed = new Originals([]);
  /** Decided when the reading starts: a card may be away for a moment when it is asked for. */
  private cards: readonly Card[] = [];
  /** Paths that came or went at that very time. They wait. */
  private unsure: string[] = [];
  private readonly progress: { done: number; total: number; copying?: true };
  private candidates: string[] = [];
  /** Those that may be here already. They are looked at first: they tell which shoot the others belong to. */
  private maybe = new Set<string>();
  private undecided = 0;
  private looked = 0;
  /** Files that need nothing more. */
  private done = 0;
  /** Photos of the cards that are on a disk, and where. */
  private readonly safe = new Map<string, string>();
  /** Files on a card with the same picture as another one that is on its way. */
  private readonly twins = new Map<string, string>();
  /** Copies made for photos of the library. */
  private readonly brought = new Map<string, Promise<string>>();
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
    this.progress = { done: note.done, total: note.total };
    this.result.shootId = note.shootId;
    this.leaving = new Promise((resolve) => {
      job.leave = () => {
        this.left = true;
        resolve();
      };
    });
  }

  async run(): Promise<ImportResult> {
    const { service, note } = this.from, { result } = this;
    const { errors } = await this.find();
    const { candidates } = this;
    result.errors.push(...errors);
    await this.prepare();
    const files = [...this.maybe, ...candidates.filter((file) => !this.maybe.has(file))];
    await each(files, READ_AT_ONCE, (file) => Promise.race([this.look(file), this.leaving]), this.stopped);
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
    return this.cards.some((card) => isInside(file, card.root));
  }
  /** Finds the files, and which of them are on a card: a photo taken for one on a disk would stay on its card. */
  private async find() {
    const { note } = this.from, paths = await Promise.all(note.paths.map((file) => realpath(file).catch(() => file)));
    const before = await locate(paths);
    const { candidates, errors } = await collectImportCandidates(paths, this.stopped);
    const cards = await locate(paths);
    this.cards = cards.filter((card) => !!card);
    for (const [i, file] of paths.entries())
      if (!sameCard(before[i], cards[i]) || (!cards[i] && note.cards?.includes(file)) || (cards[i] === undefined && !(await isDeleted(file)))) this.unsure.push(file);
    this.candidates = candidates.filter((file) => !this.unsure.some((away) => isInside(file, away)));
    if (this.cards.length) {
      this.progress.copying = true;
      this.removed = new Originals(this.from.service.removedSince(""));
    }
    const known = paths.filter((_, i) => cards[i]);
    if (known.some((file) => !note.cards?.includes(file))) await this.from.service.importIsAt(note.id, { cards: [...new Set([...(note.cards ?? []), ...known])] });
    return { errors };
  }
  private async isSafe(photo: Photo) {
    return !photo.missing && (await there(photo.path)) && !(await onCard([photo.path])).length && !(await goesWith(this.cards, photo.path));
  }

  private async prepare() {
    const { service, note } = this.from, { candidates, known, progress } = this;
    this.maybe = new Set(candidates.filter((file) => known.at(file).length || known.mayHave(path.basename(file))));
    this.undecided = this.maybe.size;
    // The folders of a camera are used again and again.
    const reused = this.cards.length > 0 || isCameras(note.folder, [...candidates, ...note.paths]), [only] = note.paths;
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
    const out = card ? await this.which(file, this.out.alike(original)) : asFound(this.out.untouched(original));
    if (out) {
      if (card && out.how === "same" && (await this.isSafe(out.photo))) this.safe.set(file, out.photo.path);
      return false;
    }
    // A file not touched since it was imported need not be read again.
    let found = card ? await this.which(file, known.alike(original)) : asFound(known.untouched(original));
    const details = found?.photo ?? (await this.from.engine.inspect(file));
    if (this.left) return false;
    const dated = { ...original, capturedAt: found ? found.photo.capturedAt : (details.metadata?.Captured ?? null) };
    for (const other of known.at(file)) if (!sameInPlace(other, dated)) this.replaced.set(other.id, file);
    found ??= card ? await this.which(file, known.alike(dated)) : asFound(known.match(dated));
    if (found) {
      await this.isHere(found, dated);
      return false;
    }
    const photo = newPhoto(dated, { ...details, size });
    known.add(photo);
    this.waiting.push(photo);
    return true;
  }
  /**
   * Which of these photos a file on a card is. Name, size and time are not enough to give up the original: another
   * camera's photo may have the same, and the copy may have been cut short.
   */
  private async which(file: string, photos: readonly Photo[]): Promise<Found | undefined> {
    const { service } = this.from, found: Found[] = [];
    for (const one of photos) {
      const photo = service.has(one.id) ? service.photo(one.id) : one;
      const kept = await stat(photo.path).catch(() => null), how = kept ? await compare(file, photo.path) : "gone";
      if (how === "same") return { photo, how };
      // Two files on the cards that differ are both brought.
      if (kept && this.isOnCard(photo.path)) continue;
      if (photo.missing || how === "gone") found.push({ photo, how: "gone" });
      // With the size and time it was imported with, that is another photo, not this one changed.
      else if (how === "damaged" || kept!.size !== photo.size || !sameTime(kept!.mtime, (await stat(file)).mtime)) found.push({ photo, how });
    }
    const gone = found.filter(({ how }) => how === "gone");
    return found.find(({ how }) => how === "damaged") ?? found.find(({ how }) => how === "other") ?? (gone.length === 1 ? gone[0] : undefined);
  }
  /** The library has it. Its original may have moved to this file, or be on a card only. */
  private async isHere({ photo: { id, path: other }, how }: Found, original: Original) {
    const { service } = this.from, { result, brought } = this, card = this.isOnCard(original.path);
    const photo = service.has(id) ? service.photo(id) : undefined;
    // A second file of a photo that waits.
    if (!photo && card && how === "same") this.twins.set(original.path, other);
    let back = photo?.missing === true;
    if (card && photo && how !== "other") {
      if (how === "same" && (await this.isSafe(photo))) this.safe.set(original.path, photo.path);
      else {
        // The same picture may be on the cards twice.
        let copy = brought.get(id);
        const first = !copy;
        if (!copy) brought.set(id, (copy = this.copy({ ...photo, ...original }, service.shoot(photo.shootId))));
        const file = await copy;
        if (this.left) return;
        if (first) {
          await service.learn([id], () => ({ ...original, ...placed(file), missing: undefined }));
          this.countCopy(original.path, file);
        } else {
          back = false;
          this.safe.set(original.path, file);
        }
      }
    } else if (back && !card) await service.learn([id], () => ({ ...original, ...placed(original.path), missing: undefined }));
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
    const { service, note } = this.from, { name } = note, { begun, result } = this;
    const photos = service.allPhotos(), { shoots } = service.state();
    const here = new Set([...result.found, ...result.already].flatMap((id) => (service.has(id) ? service.photo(id).shootId : [])));
    const time = (photo: Photo) => Date.parse(takenAt(photo));
    return chooseShoot({
      begun,
      from: begun || note.paths.length !== 1 ? undefined : shootFrom(note.paths[0]!, this.event !== null, shoots, photos),
      here: shoots.filter((shoot) => here.has(shoot.id)),
      name: begun ? undefined : name,
      taken: this.waiting.map(time),
      takenIn: (shoot) => photos.filter((photo) => photo.shootId === shoot.id).map(time),
      hereKnown: !this.undecided,
      allRead: this.looked === this.candidates.length || this.from.job.stopped || this.failure !== undefined,
    });
  }
  private create(): Shoot {
    const name = (this.begun ? undefined : this.from.note.name) || (this.event ? path.basename(this.event) : dateName(this.waiting.map(takenAt).sort()[0]!));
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
  private async save(photos: Photo[], shoot: Shoot, done: number, copied = false) {
    const { service, note, source, onAdded } = this.from, { result } = this;
    const ids = await service.add(photos.map((photo) => ({ ...photo, shootId: shoot.id })), shoot, {
      source, copied, import: { id: note.id, done }, ...(!result.imported.length && { action: `Import into ${shoot.name}` }),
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
      saving = saving.then(() => (batch.length ? this.save(batch, shoot, done, true) : undefined));
      // Told at the end.
      saving.catch(() => {});
    };
    const bring = async (photo: Photo) => {
      try {
        const file = await this.copy(photo, shoot);
        if (this.left) return;
        ready.push({ ...photo, ...placed(file) });
        this.countCopy(photo.path, file);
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
  private countCopy(original: string, file: string) {
    this.safe.set(original, file);
    this.result.copied = (this.result.copied ?? 0) + 1;
    this.result.copiedTo = path.dirname(file);
  }
  /** Where the copy of a photo is, made now unless one is here from before. */
  private async copy(photo: Photo, shoot: Shoot): Promise<string> {
    for (const before of this.removed.alike(photo))
      if ((await this.isSafe({ ...before, missing: undefined })) && (await sameFile(photo.path, before.path))) return before.path;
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
    let made = real;
    while (!(await there(made)) && path.dirname(made) !== made) made = path.dirname(made);
    if (await goesWith(this.cards, await realpath(made))) throw new Error(`COPY_FOLDER_ON_CARD: ${copyFolder} is on the memory card itself`);
    return shoot.folder && path.dirname(shoot.folder) === real ? shoot.folder : path.join(copyFolder, folderName(shoot.name));
  }

  /** Forgets the import when it is over, or notes how far it came. */
  private async settle(unread: number) {
    const { service, note, job, closing } = this.from, { result, candidates, done, failure } = this;
    const early = done < candidates.length, quits = closing() && !job.stopped && !failure;
    const away = quits || job.stopped ? [] : [...this.unsure, ...(result.errors.length ? await awayOf(note) : [])];
    const over = !quits && !away.length && (job.stopped || !failure);
    if (this.cards.length) {
      for (const [file, other] of this.twins) if (this.safe.has(other)) this.safe.set(file, this.safe.get(other)!);
      result.copied ??= 0;
      Object.assign(result, await onlyOnCards(this.cards, candidates.filter((file) => this.isOnCard(file)), this.safe, over && !early && !unread && !job.stopped));
    }
    if (quits) {
      // Before the folders were read, nothing is known yet.
      if (early) await service.importIsAt(note.id, { done: Math.max(note.done, done) });
      else if (candidates.length) await service.forgetImport(note.id);
      return;
    }
    // Also when it was given up before the folders were read.
    if (job.stopped && (early || !candidates.length)) result.cancelled = true;
    if (over) return service.forgetImport(note.id);
    const lost = (error: ImportError) => away.some((file) => isInside(error.path, file));
    const missed = result.errors.slice(unread).filter(lost).length;
    result.errors = result.errors.filter((error) => !lost(error));
    result.unfinished = true;
    if (failure === "full") result.diskFull = true;
    await service.importIsAt(note.id, { done: done - missed, total: this.progress.total, diskFull: failure === "full" });
  }
}
