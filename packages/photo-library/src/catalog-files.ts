import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  open as openFile,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Activity, Photo, Shoot } from "@lumacast/photo-model";
import { activitySchema, idSchema, importNotesSchema, journalEntrySchema, shootSchema, storedPhotoSchema, type ImportNote } from "./catalog-schema.js";
import { syncFolder } from "./drives.js";
import { applyPhotoPatch } from "./stored-photo.js";

/** 1 was before shoots and the native engine. */
const CATALOG_VERSION = 2;

export const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** A validated snapshot: the whole catalog as `catalog.json` held it. */
export type Snapshot = {
  photos: Map<string, Photo>;
  shoots: Shoot[];
  imports: ImportNote[];
  selection: string[];
  activity: Activity[];
  epoch: string;
  /** Written by an earlier version of the app. */
  old: boolean;
};

export type Replayed = {
  photos: Map<string, Photo>;
  shoots: Shoot[];
  imports: ImportNote[];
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
    if (raw.version !== 1 && raw.version !== CATALOG_VERSION) throw new Error("Unsupported catalog version");
    const photos = new Map<string, Photo>();
    for (const photo of z.array(storedPhotoSchema).parse(raw.photos)) {
      if (photos.has(photo.id))
        throw new Error(`Duplicate photo ID: ${photo.id}`);
      photos.set(photo.id, photo);
    }
    return {
      photos,
      shoots: z.array(shootSchema).parse(raw.shoots ?? []),
      // Losing these costs a second look at a folder, never the catalog.
      imports: importNotesSchema.catch([]).parse(raw.imports ?? []),
      selection: z.array(idSchema).parse(raw.selection ?? []),
      activity: z
        .array(activitySchema)
        .max(200)
        .parse(raw.activity ?? []),
      epoch: typeof raw.epoch === "string" && raw.epoch ? raw.epoch : randomUUID(),
      old: raw.version !== CATALOG_VERSION,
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
  async replayJournal(base: Pick<Snapshot, "epoch" | "photos" | "shoots" | "imports" | "activity">): Promise<Replayed> {
    const out: Replayed = { photos: base.photos, shoots: base.shoots, imports: base.imports, activity: base.activity, applied: 0, bytes: 0, torn: false };
    let text: string;
    try {
      text = await readFile(this.journalPath, "utf8");
    } catch {
      return out;
    }
    // One copy for the whole journal: a library is large and its lines are many.
    const photos = new Map(base.photos);
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const entry = journalEntrySchema.parse(JSON.parse(line));
        if (entry.e !== base.epoch) continue;
        // All of a line or nothing of it, so it is worked out before anything changes.
        const gone = new Set(entry.rm), changed = new Map<string, Photo>();
        for (const item of entry.up) {
          if (item.path !== undefined) changed.set(item.id, item);
          else {
            const prev = changed.get(item.id) ?? (gone.has(item.id) ? undefined : photos.get(item.id));
            if (!prev) throw new Error(`Journal patch for unknown photo ${item.id}`);
            changed.set(item.id, applyPhotoPatch(prev, item));
          }
        }
        for (const id of gone) photos.delete(id);
        for (const [id, photo] of changed) photos.set(id, photo);
        if (entry.shoots) out.shoots = entry.shoots;
        if (entry.imports) out.imports = entry.imports;
        for (const news of entry.read ?? []) out.imports = out.imports.map((note) => (note.id === news.id ? { ...note, ...news } : note));
        if (entry.a) out.activity = [entry.a, ...out.activity].slice(0, 200);
        out.applied++;
        out.bytes += line.length + 1;
      } catch {
        out.torn = true;
        break;
      }
    }
    out.photos = photos;
    return out;
  }

  /** Copies the files of an earlier version aside, once, before anything new is written over them. */
  async keepOld(): Promise<void> {
    const folder = `${this.catalogPath}.before-upgrade`;
    if (await stat(folder).catch(() => null)) return;
    // Made under another name first, so a folder called this is always whole.
    const part = `${folder}.part`;
    await rm(part, { recursive: true, force: true });
    await mkdir(part);
    for (const file of [this.catalogPath, this.backupPath, this.journalPath, this.trashPath])
      await copyFile(file, path.join(part, path.basename(file))).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    await rename(part, folder);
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
    state: { photos: Iterable<Photo>; shoots: readonly Shoot[]; imports: readonly ImportNote[]; selection: readonly string[]; activity: readonly Activity[] },
    keepBackup: boolean,
  ): Promise<string> {
    const epoch = randomUUID();
    const temp = `${this.catalogPath}.${randomUUID()}.tmp`;
    try {
      // On the disk before it replaces the old one and the journal goes.
      await writeFile(
        temp,
        JSON.stringify({
          version: CATALOG_VERSION,
          epoch,
          shoots: state.shoots,
          photos: [...state.photos],
          imports: state.imports,
          selection: state.selection,
          activity: state.activity,
        }),
        { mode: 0o600, flush: true },
      );
      // The catalog being replaced loaded or saved cleanly, so it is a good
      // restore point. A backup failure must not fail the save.
      if (keepBackup)
        await copyFile(this.catalogPath, this.backupPath).catch(() => {});
      await rename(temp, this.catalogPath);
      await syncFolder(path.dirname(this.catalogPath));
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
