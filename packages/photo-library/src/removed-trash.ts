import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { Photo, RemovedBatch } from "@lumacast/photo-model";
import { trashFileSchema, type TrashFile } from "./catalog-schema.js";

/** Removed photos stay restorable this long, including across restarts. */
export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** Bounds on what the trash file can grow to (a photo may carry 200 history recipes). */
const MAX_BATCHES = 50;
const MAX_BYTES = 64 * 1024 * 1024;
const NAMES_SHOWN = 3;

export type TrashEntry = { photo: Photo; index: number };
export type TrashBatch = { id: string; removedAt: string; entries: TrashEntry[] };

/**
 * Photos removed from the library, kept in memory and in a small file beside
 * the catalog so Undo and "Recently removed" survive a restart. Losing the
 * file costs only that recoverability, never the catalog.
 */
export class RemovedTrash {
  private batches: TrashBatch[] = [];
  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    try {
      const parsed: TrashFile = trashFileSchema.parse(JSON.parse(await readFile(this.filePath, "utf8")));
      this.batches = parsed.batches.map((batch) => ({
        ...batch,
        entries: batch.entries.map((entry) => ({ photo: Object.freeze(entry.photo), index: entry.index })),
      }));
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

  record(entries: TrashEntry[]) {
    this.batches.push({ id: randomUUID(), removedAt: new Date(this.now()).toISOString(), entries });
    this.expire();
  }

  /** The recorded entries for these photo ids. */
  find(ids: ReadonlySet<string>): Map<string, TrashEntry> {
    const found = new Map<string, TrashEntry>();
    for (const batch of this.batches)
      for (const entry of batch.entries)
        if (ids.has(entry.photo.id)) found.set(entry.photo.id, entry);
    return found;
  }

  /** Takes restored photos out of the trash. */
  take(ids: ReadonlySet<string>) {
    this.batches = this.batches
      .map((batch) => ({ ...batch, entries: batch.entries.filter((entry) => !ids.has(entry.photo.id)) }))
      .filter((batch) => batch.entries.length);
  }

  /** Newest first, for the "Recently removed" list. */
  list(): RemovedBatch[] {
    this.expire();
    return [...this.batches].reverse().map((batch) => ({
      id: batch.id,
      removedAt: batch.removedAt,
      photoIds: batch.entries.map((entry) => entry.photo.id),
      names: batch.entries.slice(0, NAMES_SHOWN).map((entry) => entry.photo.name),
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
