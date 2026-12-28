import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { asArrived, type Photo } from '@lumacast/photo-model';
import type { PhotoEngine } from '@lumacast/photo-imaging';

export const THUMBNAIL_EDGE = 512;
const AT_ONCE = 4;
/** Reading the picture in a file is quick, and has to hold its own next to photos being measured. */
const READ_AT_ONCE = 16;
/** More than any window shows at once. Older requests are of photos that were scrolled past; a tile still there asks again. */
const MAX_WAITING = 200;
/** Lets a slider come to rest before its photo gets a new picture ahead of time. */
const AHEAD_AFTER_MS = 400;
const MAX_BYTES = 1024 ** 3;
/** Raise when the engine's pictures change, so old ones are made again. */
const LOOK_VERSION = 1;

/** Newer requests took its place. Nothing is wrong with the photo. */
export class PassedOver extends Error {}

class Turns {
  /** Newest last; the last goes first, because that is what is on screen after scrolling. */
  private readonly queue: { go: () => void; /** Only for a tile, which asks again. */ drop: (() => void) | null }[] = [];
  private running = 0;
  constructor(private readonly atOnce: number) {}
  async take<T>(work: () => Promise<T>, droppable: boolean): Promise<T> {
    if (this.running < this.atOnce) this.running++;
    else {
      await new Promise<void>((go, reject) => {
        this.queue.push({ go, drop: droppable ? () => reject(new PassedOver()) : null });
        const oldest = this.queue.length > MAX_WAITING ? this.queue.findIndex(({ drop }) => drop) : -1;
        if (oldest >= 0) this.queue.splice(oldest, 1)[0]!.drop!();
      });
    }
    try {
      return await work();
    } finally {
      const next = this.queue.pop();
      if (next) next.go();
      else this.running--;
    }
  }
}

/** Small pictures of the photos as edited, kept on disk between launches. A photo whose original is gone still has its last one. */
export class Thumbnails {
  private readonly pending = new Map<string, { work: Promise<Uint8Array | null>; background: boolean }>();
  private readonly makes = new Turns(AT_ONCE);
  private readonly reads = new Turns(READ_AT_ONCE);
  /** Each photo when last looked at. */
  private known = new Map<string, Photo>();
  /** Where the picture is that a photo had before its last change. */
  private readonly before = new Map<string, string>();
  private readonly ahead = new Map<string, Photo>();
  private making = false;
  constructor(
    private readonly directory: string,
    private readonly engine: Pick<PhotoEngine, 'encode' | 'embeddedPreview'>,
    /** Resolves when nothing more urgent than pictures made ahead is going on: an export. */
    private readonly quiet: () => Promise<unknown> = async () => {},
  ) {}

  private fileFor(photo: Photo, of: Photo['recipe'] | 'preview' = photo.recipe) {
    const key = JSON.stringify([LOOK_VERSION, photo.path, photo.size, photo.modifiedAt, of]);
    const name = createHash('sha256').update(key).digest('hex').slice(0, 40);
    return path.join(this.directory, name.slice(0, 2), `${name}.jpg`);
  }
  /** For the grid. A photo nobody has edited shows the picture in its file until its measures arrive, which takes a fraction of the time. */
  async show(photo: Photo): Promise<Uint8Array> {
    if (!photo.measures && photo.revision === 0) {
      const made = await readFile(this.fileFor(photo)).catch(() => null);
      const quick = made ?? (await this.preview(photo));
      if (quick) return quick;
    }
    return this.make(photo, 'visible', true);
  }
  /** Null when the file has none. */
  private preview(photo: Photo): Promise<Uint8Array | null> {
    const file = this.fileFor(photo, 'preview');
    return this.once(file, () => this.reads.take(async () => {
      const bytes = await this.engine.embeddedPreview(photo.path, THUMBNAIL_EDGE).catch(() => null);
      if (bytes) void this.keep(file, bytes);
      return bytes;
    }, true));
  }
  get(photo: Photo, priority: 'visible' | 'background' = 'visible'): Promise<Uint8Array> {
    // It may have joined a tile's request, which can be passed over.
    return this.make(photo, priority, false).catch((error) => {
      if (error instanceof PassedOver) return this.make(photo, priority, false);
      throw error;
    });
  }
  private make(photo: Photo, priority: 'visible' | 'background', droppable: boolean): Promise<Uint8Array> {
    const file = this.fileFor(photo);
    const make = async () => {
      const bytes = await this.engine.encode({ path: photo.path, recipe: photo.recipe, format: 'jpeg', quality: 82, maxEdge: THUMBNAIL_EDGE, draft: true, priority });
      // Kept for next time; showing it does not wait for the disk.
      void this.keep(file, bytes);
      return bytes;
    };
    return this.once(file, () => (priority === 'visible' ? this.makes.take(make, droppable) : make()), priority === 'background');
  }
  /** A picture from before the last change, or from before all of them, if it is at hand: something to look at until the right one is made. */
  async last(photo: Photo): Promise<Uint8Array | null> {
    for (const file of [this.before.get(photo.id), this.fileFor(photo, asArrived(photo)), this.fileFor(photo, 'preview')]) {
      const bytes = file && (await readFile(file).catch(() => null));
      if (bytes) return bytes;
    }
    return null;
  }
  /** Makes the pictures of photos that were edited or measured since the last call, so the grid has them when it comes back. */
  follow(photos: Iterable<Photo>) {
    const known = new Map<string, Photo>();
    for (const photo of photos) {
      known.set(photo.id, photo);
      const old = this.known.get(photo.id);
      if (!old || old === photo || photo.missing || (old.revision === photo.revision && Boolean(old.measures) === Boolean(photo.measures))) continue;
      const file = this.fileFor(old);
      // Several changes in a row: only pictures that were made count.
      if (file !== this.fileFor(photo) && !this.ahead.has(photo.id)) this.before.set(photo.id, file);
      this.ahead.delete(photo.id);
      this.ahead.set(photo.id, photo);
    }
    this.known = known;
    for (const id of this.before.keys()) if (!known.has(id)) this.before.delete(id);
    for (const id of this.ahead.keys()) if (known.get(id)?.missing ?? !known.has(id)) this.ahead.delete(id);
    if (this.ahead.size && !this.making) void this.makeAhead();
  }
  private async makeAhead() {
    this.making = true;
    await new Promise((resolve) => setTimeout(resolve, AHEAD_AFTER_MS));
    while (this.ahead.size) {
      await this.quiet().catch(() => {});
      const [photo] = this.ahead.values();
      if (!photo) break;
      this.ahead.delete(photo.id);
      if (!(await stat(this.fileFor(photo)).catch(() => null))) await this.get(photo, 'background').catch(() => {});
    }
    this.making = false;
  }
  /** One reading or making of a file at a time, for everyone who asks. Someone at the screen does not wait for work in the background. */
  private once<T extends Uint8Array | null>(file: string, make: () => Promise<T>, background = false): Promise<T> {
    const under = this.pending.get(file);
    if (under && (background || !under.background)) return under.work as Promise<T>;
    const work = readFile(file).then((bytes) => bytes as Uint8Array as T, make).finally(() => {
      if (this.pending.get(file)?.work === work) this.pending.delete(file);
    });
    this.pending.set(file, { work, background });
    return work;
  }
  private async keep(file: string, bytes: Uint8Array) {
    const temporary = `${file}.${randomUUID()}`;
    try {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(temporary, bytes);
      await rename(temporary, file);
    } catch {
      await unlink(temporary).catch(() => {});
    }
  }
  /** Deletes the oldest pictures when there are too many. */
  async tidy(maxBytes = MAX_BYTES) {
    const names = await readdir(this.directory, { recursive: true }).catch(() => []);
    const files: { file: string; size: number; time: number }[] = [];
    for (const name of names) {
      const file = path.join(this.directory, name);
      const info = await stat(file).catch(() => null);
      if (info?.isFile()) files.push({ file, size: info.size, time: info.mtimeMs });
    }
    let total = files.reduce((sum, { size }) => sum + size, 0);
    for (const { file, size } of files.sort((a, b) => a.time - b.time)) {
      if (total <= maxBytes) return;
      await unlink(file).catch(() => {});
      total -= size;
    }
  }
}
