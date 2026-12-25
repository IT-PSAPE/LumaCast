import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { Photo, RemovedBatch, Shoot } from "@lumacast/photo-model";
import { trashFileSchema } from "./catalog-schema.js";

/** Removed photos stay restorable this long, including across restarts. */
export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BATCHES = 50;
const MAX_BYTES = 64 * 1024 * 1024;
const NAMES_SHOWN = 3;

type TrashBatch = { id: string; removedAt: string; entries: { photo: Photo }[]; shoots: Shoot[] };

/**
 * Photos removed from the library, kept in memory and in a small file beside
 * the catalog so "Recently removed" survives a restart. Losing the file costs
 * only that, never the catalog.
 */
export class RemovedTrash {
  private batches: TrashBatch[] = [];
  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    try {
      this.batches = trashFileSchema.parse(JSON.parse(await readFile(this.filePath, "utf8"))).batches;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        console.error("Removed photos could not be read:", (error as Error).message);
      this.batches = [];
    }
    this.expire();
  }

  private expire() {
    const cutoff = this.now() - TRASH_RETENTION_MS;
    this.batches = this.batches
      .filter((batch) => Date.parse(batch.removedAt) >= cutoff && batch.entries.length)
      .slice(-MAX_BATCHES);
  }

  record(photos: Photo[], shoots: Shoot[]) {
    this.batches.push({ id: randomUUID(), removedAt: new Date(this.now()).toISOString(), entries: photos.map((photo) => ({ photo })), shoots });
    this.expire();
  }

  find(ids: ReadonlySet<string>): Map<string, Photo> {
    return new Map(this.batches.flatMap((batch) => batch.entries).filter(({ photo }) => ids.has(photo.id)).map(({ photo }) => [photo.id, photo]));
  }
  /** Where the photos were that have been removed since. */
  pathsSince(time: string): Set<string> {
    return new Set(this.batches.filter((batch) => batch.removedAt >= time).flatMap((batch) => batch.entries).map(({ photo }) => photo.path));
  }
  /** A shoot as it was when its photos were removed, newest first. */
  shoot(id: string): Shoot | undefined {
    return this.batches.flatMap((batch) => batch.shoots).reverse().find((shoot) => shoot.id === id);
  }

  /** Takes restored photos out. Returns whether there were any. */
  take(ids: ReadonlySet<string>): boolean {
    const before = this.batches;
    this.batches = before
      .map((batch) => {
        const entries = batch.entries.filter(({ photo }) => !ids.has(photo.id));
        return entries.length === batch.entries.length ? batch : { ...batch, entries };
      })
      .filter((batch) => batch.entries.length);
    return this.batches.length !== before.length || this.batches.some((batch, i) => batch !== before[i]);
  }

  /** Newest first, for the "Recently removed" list. */
  list(): RemovedBatch[] {
    this.expire();
    return [...this.batches].reverse().map((batch) => ({
      id: batch.id,
      removedAt: batch.removedAt,
      photoIds: batch.entries.map(({ photo }) => photo.id),
      names: batch.entries.slice(0, NAMES_SHOWN).map(({ photo }) => photo.name),
    }));
  }

  /** Atomically writes the trash file (or deletes it when empty). Oldest batches go first when it grows too large. */
  async save(): Promise<void> {
    this.expire();
    if (!this.batches.length) {
      await unlink(this.filePath).catch(() => {});
      return;
    }
    let text = JSON.stringify({ version: 1, batches: this.batches });
    while (text.length > MAX_BYTES && this.batches.length > 1) {
      this.batches.shift();
      text = JSON.stringify({ version: 1, batches: this.batches });
    }
    const temp = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, text, { mode: 0o600 });
      await rename(temp, this.filePath);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }
}
