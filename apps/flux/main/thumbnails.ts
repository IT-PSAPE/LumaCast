import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Photo } from '@lumacast/photo-model';
import type { PhotoEngine } from '@lumacast/photo-imaging';

export const THUMBNAIL_EDGE = 512;
const AT_ONCE = 4;
const MAX_BYTES = 1024 ** 3;
/** Raise when the engine's pictures change, so old ones are made again. */
const LOOK_VERSION = 1;

/** Small pictures of the photos as edited, kept on disk between launches. A photo whose original is gone still has its last one. */
export class Thumbnails {
  private readonly pending = new Map<string, Promise<Uint8Array>>();
  /** Newest last; the last goes first, because that is what is on screen after scrolling. */
  private readonly queue: (() => void)[] = [];
  private running = 0;
  constructor(
    private readonly directory: string,
    private readonly engine: Pick<PhotoEngine, 'encode' | 'embeddedPreview'>,
  ) {}

  private fileFor(photo: Photo) {
    const key = JSON.stringify([LOOK_VERSION, photo.path, photo.size, photo.modifiedAt, photo.recipe]);
    const name = createHash('sha256').update(key).digest('hex').slice(0, 40);
    return path.join(this.directory, name.slice(0, 2), `${name}.jpg`);
  }
  /** For the grid. A photo nobody has edited shows the picture in its file until its measures arrive, which takes a fraction of the time. */
  async show(photo: Photo): Promise<Uint8Array> {
    if (!photo.measures && photo.revision === 0) {
      const made = await readFile(this.fileFor(photo)).catch(() => null);
      const quick = made ?? (await this.engine.embeddedPreview(photo.path, THUMBNAIL_EDGE).catch(() => null));
      if (quick) return quick;
    }
    return this.get(photo);
  }
  get(photo: Photo, priority: 'visible' | 'background' = 'visible'): Promise<Uint8Array> {
    const file = this.fileFor(photo);
    let work = this.pending.get(file);
    if (!work) {
      work = readFile(file).catch(() => this.make(photo, file, priority)).finally(() => this.pending.delete(file));
      this.pending.set(file, work);
    }
    return work;
  }
  private async make(photo: Photo, file: string, priority: 'visible' | 'background'): Promise<Uint8Array> {
    const inTurn = priority === 'visible';
    if (inTurn && this.running >= AT_ONCE) await new Promise<void>((resolve) => this.queue.push(resolve));
    else if (inTurn) this.running++;
    try {
      const bytes = await this.engine.encode({ path: photo.path, recipe: photo.recipe, format: 'jpeg', quality: 82, maxEdge: THUMBNAIL_EDGE, draft: true, priority });
      // Kept for next time; showing it does not wait for the disk.
      void this.keep(file, bytes);
      return bytes;
    } finally {
      if (inTurn) {
        const next = this.queue.pop();
        if (next) next();
        else this.running--;
      }
    }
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
