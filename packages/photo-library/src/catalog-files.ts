import { randomUUID } from "node:crypto";
import {
  copyFile,
  open as openFile,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Activity, Photo } from "@lumacast/photo-model";
import {
  activitySchema,
  idSchema,
  journalEntrySchema,
  photoSchema,
  type JournalEntry,
} from "./catalog-schema.js";
import { reinsert } from "./draft.js";
import { applyPhotoPatch } from "./journal-delta.js";

export const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** A validated snapshot: the whole catalog as `catalog.json` held it. */
export type Snapshot = {
  photos: Map<string, Photo>;
  selection: string[];
  activity: Activity[];
  epoch: string;
  /** False for catalogs written before snapshots carried an epoch. */
  hadEpoch: boolean;
};

export type Replayed = {
  photos: Map<string, Photo>;
  activity: Activity[];
  /** Journal lines applied. */
  applied: number;
  /** Bytes of the lines applied (what a continued journal already holds). */
  bytes: number;
  /** A line was torn or invalid; the journal must be folded into a fresh snapshot. */
  torn: boolean;
};

/**
 * The files behind a catalog: snapshot, backup, journal and selection. Owns
 * validation and atomic replacement; knows nothing about editing.
 */
export class CatalogFiles {
  constructor(readonly catalogPath: string) {}
  get selectionPath() {
    return path.join(
      path.dirname(this.catalogPath),
      `${path.basename(this.catalogPath, ".json")}.selection.json`,
    );
  }
  get journalPath() {
    return `${this.catalogPath}.journal`;
  }
  get backupPath() {
    return `${this.catalogPath}.bak`;
  }
  get trashPath() {
    return `${this.catalogPath}.trash.json`;
  }

  /** Validates a parsed snapshot. Throws when it is not a usable catalog. */
  static parseSnapshot(parsed: unknown): Snapshot {
    if (typeof parsed !== "object" || parsed === null)
      throw new Error("Unsupported catalog version");
    const raw = parsed as Record<string, unknown>;
    if (raw.version !== 1) throw new Error("Unsupported catalog version");
    const photos = new Map<string, Photo>();
    for (const photo of z.array(photoSchema).parse(raw.photos)) {
      if (photos.has(photo.id))
        throw new Error(`Duplicate photo ID: ${photo.id}`);
      photos.set(photo.id, Object.freeze(photo));
    }
    const hadEpoch = typeof raw.epoch === "string" && raw.epoch.length > 0;
    return {
      photos,
      selection: z.array(idSchema).parse(raw.selection ?? []),
      activity: z
        .array(activitySchema)
        .max(200)
        .parse(raw.activity ?? []),
      epoch: hadEpoch ? (raw.epoch as string) : randomUUID(),
      hadEpoch,
    };
  }
  async readSnapshot(): Promise<Snapshot> {
    return CatalogFiles.parseSnapshot(JSON.parse(await readFile(this.catalogPath, "utf8")));
  }
  async readBackup(): Promise<Snapshot> {
    return CatalogFiles.parseSnapshot(JSON.parse(await readFile(this.backupPath, "utf8")));
  }

  /** The selection file, when present and valid, is newer than the snapshot's copy. */
  async readSelection(): Promise<string[] | undefined> {
    try {
      return z.array(idSchema).parse(JSON.parse(await readFile(this.selectionPath, "utf8")));
    } catch {
      return undefined;
    }
  }
  async writeSelection(ids: readonly string[]): Promise<void> {
    const temp = `${this.selectionPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(ids), { mode: 0o600 });
      await rename(temp, this.selectionPath);
    } finally {
      await unlink(temp).catch(() => {});
    }
  }

  /** Replays journal lines of `epoch`; stops at the first torn or invalid line. */
  async replayJournal(base: {
    epoch: string;
    photos: Map<string, Photo>;
    activity: Activity[];
  }): Promise<Replayed> {
    let text: string;
    try {
      text = await readFile(this.journalPath, "utf8");
    } catch {
      return { photos: base.photos, activity: base.activity, applied: 0, bytes: 0, torn: false };
    }
    let photos = base.photos;
    let activity = base.activity;
    let applied = 0;
    let bytes = 0;
    let torn = false;
    for (const line of text.split("\n")) {
      if (!line) continue;
      let entry: JournalEntry;
      try {
        entry = journalEntrySchema.parse(JSON.parse(line));
      } catch {
        torn = true;
        break;
      }
      if (entry.e !== base.epoch) continue;
      try {
        const next = new Map(photos);
        for (const id of entry.rm) next.delete(id);
        for (const item of entry.up) {
          if ("path" in item) next.set(item.id, Object.freeze(item));
          else {
            const prev = next.get(item.id);
            if (!prev) throw new Error(`Journal patch for unknown photo ${item.id}`);
            next.set(item.id, Object.freeze(applyPhotoPatch(prev, item)));
          }
        }
        photos = entry.at
          ? reinsert(next, new Map(Object.entries(entry.at)))
          : next;
      } catch {
        torn = true;
        break;
      }
      activity = [entry.a, ...activity].slice(0, 200);
      applied++;
      bytes += line.length + 1;
    }
    return { photos, activity, applied, bytes, torn };
  }

  /** Appends one durable line. */
  async appendJournal(line: string): Promise<void> {
    const handle = await openFile(this.journalPath, "a", 0o600);
    try {
      await handle.appendFile(line);
      await handle.datasync();
    } finally {
      await handle.close();
    }
  }
  async discardJournal(): Promise<void> {
    await unlink(this.journalPath).catch(() => {});
  }

  /**
   * Atomically replaces catalog.json under a new epoch (returned), then
   * discards the journal. The previous snapshot becomes .bak.
   */
  async writeSnapshot(
    state: { photos: Iterable<Photo>; selection: readonly string[]; activity: readonly Activity[] },
    keepBackup: boolean,
  ): Promise<string> {
    const epoch = randomUUID();
    const temp = `${this.catalogPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(
        temp,
        JSON.stringify({
          version: 1,
          epoch,
          photos: [...state.photos],
          selection: state.selection,
          activity: state.activity,
        }),
        { mode: 0o600 },
      );
      // The catalog being replaced loaded or saved cleanly, so it is a good
      // restore point. A backup failure must not fail the save.
      if (keepBackup)
        await copyFile(this.catalogPath, this.backupPath).catch(() => {});
      await rename(temp, this.catalogPath);
    } finally {
      await unlink(temp).catch(() => {});
    }
    await this.discardJournal();
    return epoch;
  }

  /** Sets the unreadable catalog and its journal aside (never deleted); returns the catalog's new path. */
  async setAsideDamaged(): Promise<string> {
    const damagedPath = `${this.catalogPath}.damaged-${stamp()}`;
    await rename(this.catalogPath, damagedPath);
    // The journal belonged to the damaged snapshot; set it aside with it.
    await rename(this.journalPath, `${this.journalPath}.damaged-${stamp()}`).catch(() => {});
    return damagedPath;
  }

  /** Sets the damaged catalog, its backup, journal and trash aside. */
  static async setAsideAll(catalogPath: string): Promise<void> {
    const suffix = `.damaged-${stamp()}`;
    for (const file of [
      catalogPath,
      `${catalogPath}.bak`,
      `${catalogPath}.journal`,
      `${catalogPath}.trash.json`,
    ]) {
      await rename(file, `${file}${suffix}`).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
    }
  }
}
