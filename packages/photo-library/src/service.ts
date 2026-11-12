import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  realpath,
  stat,
  readdir,
  access,
  unlink,
  copyFile,
  open as openFile,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  neutralRecipe,
  recipeSchema,
  patchSchema,
  metadataPatchSchema,
  MAX_PHOTO_BATCH_SIZE,
  type Photo,
  type AppState,
  type EditRequest,
  type Recipe,
  type MetadataPatch,
  type ExportJob,
} from "@lumacast/photo-model";
import { inspectImage } from "@lumacast/photo-imaging";

import { imageExtensions } from "@lumacast/photo-model";
const extensions = new Set(imageExtensions.map((ext) => `.${ext}`));
const idSchema = z.string().min(1).max(100);
const activitySchema = z
  .object({
    id: idSchema,
    time: z.string().datetime(),
    source: z.string(),
    action: z.string(),
  })
  .strict();
const editSchema = z
  .array(
    z
      .object({
        id: idSchema,
        expectedRevision: z.number().int().nonnegative(),
        patch: patchSchema,
      })
      .strict(),
  )
  .min(1)
  .max(MAX_PHOTO_BATCH_SIZE);
const photoSchema = z.object({
  id: idSchema,
  path: z.string(),
  name: z.string(),
  folder: z.string(),
  width: z.number().positive(),
  height: z.number().positive(),
  format: z.string(),
  size: z.number().nonnegative(),
  metadata: z.record(z.string(), z.string()).optional(),
  importedAt: z.string(),
  modifiedAt: z.string(),
  rating: z.number().int().min(0).max(5),
  favorite: z.boolean(),
  missing: z.boolean().optional(),
  recipe: recipeSchema,
  revision: z.number().int().nonnegative(),
  history: z.array(recipeSchema),
  future: z.array(recipeSchema),
});
/**
 * Persistence is a snapshot (`catalog.json`) plus an append-only journal
 * (`catalog.journal`). A mutation appends one line holding only the photos it
 * changed; the snapshot is rewritten ("checkpoint") when the journal grows
 * past a bound, when idle, and on close. Each snapshot carries an epoch and
 * only journal lines of that epoch are replayed, so a crash between writing a
 * snapshot and discarding the journal can never double-apply edits.
 */
const journalEntrySchema = z.object({
  e: z.string(),
  a: activitySchema,
  up: z.array(photoSchema),
  rm: z.array(idSchema),
  /** Restored photos' former catalog positions (Undo of a removal). */
  at: z.record(idSchema, z.number().int().nonnegative()).optional(),
});
type JournalEntry = z.infer<typeof journalEntrySchema>;
/** Checkpoint when the journal holds this many entries or bytes. */
const CHECKPOINT_ENTRIES = 200;
const CHECKPOINT_BYTES = 8 * 1024 * 1024;
/** Checkpoint this long after the last mutation so catalog.json stays current. */
const CHECKPOINT_IDLE_MS = 30_000;
/** Removed photos stay restorable (Undo) for this many removals per session. */
const MAX_TRASHED_BATCHES = 20;

type RemovedBatch = { entries: { photo: Photo; index: number }[] };

/** A mutation's private view: committed photos are never mutated in place. */
class Draft {
  readonly changed = new Map<string, Photo | null>();
  readonly slots = new Map<string, number>();
  private readonly owned = new Set<string>();
  constructor(private readonly base: ReadonlyMap<string, Photo>) {}
  get(id: string): Photo | undefined {
    return this.changed.has(id)
      ? (this.changed.get(id) ?? undefined)
      : this.base.get(id);
  }
  /** A mutable private copy of a committed photo. */
  edit(id: string): Photo | undefined {
    const current = this.get(id);
    if (!current || this.owned.has(id)) return current;
    const copy: Photo = {
      ...current,
      history: [...current.history],
      future: [...current.future],
      ...(current.metadata ? { metadata: { ...current.metadata } } : {}),
    };
    this.owned.add(id);
    this.changed.set(id, copy);
    return copy;
  }
  add(photo: Photo) {
    this.owned.add(photo.id);
    this.changed.set(photo.id, photo);
  }
  remove(id: string) {
    this.owned.delete(id);
    this.changed.set(id, null);
  }
  paths(except?: string): Set<string> {
    const out = new Set<string>();
    for (const [id, photo] of this.base)
      if (id !== except && this.changed.get(id) !== null)
        out.add((this.changed.get(id) ?? photo).path);
    for (const [id, photo] of this.changed)
      if (photo && id !== except && !this.base.has(id)) out.add(photo.path);
    return out;
  }
}
/** Selection is session state: written lazily to its own small file. */
const SELECTION_SAVE_DELAY_MS = 500;
export type ChangeEvent =
  | { kind: "jobs" }
  | { kind: "selection"; source: string }
  | { kind: "missing" };
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/** The catalog is unreadable and no usable backup exists; `PhotoService.startFresh` resolves it. */
export class CatalogDamagedError extends Error {
  readonly code = "CATALOG_DAMAGED";
  constructor(
    message: string,
    readonly catalogPath: string,
  ) {
    super(message);
  }
}

/** Moves the given photos to their recorded catalog positions. */
function reinsert(
  photos: Map<string, Photo>,
  slots: ReadonlyMap<string, number>,
): Map<string, Photo> {
  const all = [...photos.values()];
  const moved = all
    .filter((p) => slots.has(p.id))
    .sort((a, b) => slots.get(a.id)! - slots.get(b.id)!);
  const rest = all.filter((p) => !slots.has(p.id));
  for (const photo of moved)
    rest.splice(Math.min(slots.get(photo.id)!, rest.length), 0, photo);
  return new Map(rest.map((p) => [p.id, p]));
}

export class PhotoService extends EventEmitter {
  private recoveredFrom: string | undefined;
  private restoreKind: "damaged" | "missing" | undefined;
  private selection: string[] = [];
  private selectionTimer: ReturnType<typeof setTimeout> | undefined;
  private selectionDirty = false;
  private selectionWrite: Promise<void> = Promise.resolve();
  /** Committed photos in catalog order; entries are frozen and replaced, never mutated. */
  private photos = new Map<string, Photo>();
  private activity: AppState["activity"] = [];
  private epoch: string = randomUUID();
  private journalEntries = 0;
  private journalBytes = 0;
  private journalDirty = false;
  private checkpointTimer: ReturnType<typeof setTimeout> | undefined;
  private trash: RemovedBatch[] = [];
  private importing: { done: number; total: number } | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  readonly jobs: ExportJob[] = [];
  private constructor(readonly catalogPath: string) {
    super();
  }
  get selectionPath() {
    return path.join(
      path.dirname(this.catalogPath),
      `${path.basename(this.catalogPath, ".json")}.selection.json`,
    );
  }
  get journalPath() {
    return `${this.catalogPath}.journal`;
  }
  static async open(catalogPath: string) {
    const s = new PhotoService(catalogPath);
    await mkdir(path.dirname(catalogPath), { recursive: true });
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(catalogPath, "utf8"));
      s.adopt(raw);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        return s.restoreMissing();
      return s.recover(e as Error);
    }
    const replayed = await s.replayJournal();
    await s.finishLoad();
    // A snapshot without an epoch (older catalogs) or a replayed/torn journal
    // is folded into a fresh snapshot before the first mutation.
    if (replayed || !(raw as { epoch?: unknown }).epoch)
      await s.checkpointNow();
    return s;
  }
  /**
   * No catalog.json. A first launch has nothing to restore; if a backup
   * exists, the catalog was deleted or lost, so restore the backup.
   */
  /** First launch: write an empty snapshot so the journal always has a base. */
  private async startEmpty(): Promise<PhotoService> {
    await this.checkpointNow();
    return this;
  }
  private async restoreMissing(): Promise<PhotoService> {
    let backup: unknown;
    try {
      backup = JSON.parse(await readFile(this.backupPath, "utf8"));
    } catch {
      return this.startEmpty();
    }
    try {
      this.adopt(backup);
    } catch {
      return this.startEmpty();
    }
    await this.finishLoad();
    await this.checkpointNow();
    this.recoveredFrom = this.backupPath;
    this.restoreKind = "missing";
    return this;
  }
  /**
   * The catalog could not be read. Restores the last backup when it is valid
   * (the damaged file is set aside, never deleted); otherwise throws
   * `CatalogDamagedError`, which the host resolves with `startFresh`.
   */
  private async recover(cause: Error): Promise<PhotoService> {
    try {
      this.adopt(JSON.parse(await readFile(this.backupPath, "utf8")));
    } catch {
      throw new CatalogDamagedError(
        `Cannot load catalog: ${cause.message}`,
        this.catalogPath,
      );
    }
    await this.finishLoad();
    const damagedPath = `${this.catalogPath}.damaged-${stamp()}`;
    await rename(this.catalogPath, damagedPath);
    // The journal belonged to the damaged snapshot; set it aside with it.
    await rename(
      this.journalPath,
      `${this.journalPath}.damaged-${stamp()}`,
    ).catch(() => {});
    await this.writeSnapshot(false);
    this.recoveredFrom = damagedPath;
    this.restoreKind = "damaged";
    return this;
  }
  /** Sets the damaged catalog and its backup aside, then opens an empty catalog. */
  static async startFresh(catalogPath: string) {
    const suffix = `.damaged-${stamp()}`;
    for (const file of [
      catalogPath,
      `${catalogPath}.bak`,
      `${catalogPath}.journal`,
    ]) {
      await rename(file, `${file}${suffix}`).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
    }
    return PhotoService.open(catalogPath);
  }
  /** Where the damaged catalog was set aside when this session restored a backup. */
  get restoredFrom(): string | undefined {
    return this.recoveredFrom;
  }
  /** Whether the restored catalog was damaged (set aside) or missing (backup used). */
  get restoredBecause(): "damaged" | "missing" | undefined {
    return this.restoreKind;
  }
  private get backupPath() {
    return `${this.catalogPath}.bak`;
  }
  /** Validates a snapshot and adopts it as the in-memory catalog. */
  private adopt(parsed: unknown) {
    if (typeof parsed !== "object" || parsed === null)
      throw new Error("Unsupported catalog version");
    const raw = parsed as Record<string, unknown>;
    if (raw.version !== 1) throw new Error("Unsupported catalog version");
    const photos = z.array(photoSchema).parse(raw.photos);
    const byId = new Map<string, Photo>();
    for (const photo of photos) {
      if (byId.has(photo.id))
        throw new Error(`Duplicate photo ID: ${photo.id}`);
      byId.set(photo.id, Object.freeze(photo));
    }
    this.selectionFromSnapshot = z.array(idSchema).parse(raw.selection ?? []);
    this.activity = z
      .array(activitySchema)
      .max(200)
      .parse(raw.activity ?? []);
    this.photos = byId;
    this.epoch =
      typeof raw.epoch === "string" && raw.epoch ? raw.epoch : randomUUID();
    this.journalEntries = 0;
    this.journalBytes = 0;
  }
  private selectionFromSnapshot: string[] = [];
  /** Applies the selection file and checks which originals still exist. */
  private async finishLoad() {
    // The selection file, when present, is newer than the catalog copy.
    const saved = await readFile(this.selectionPath, "utf8").then(
      (text) => {
        try {
          return z.array(idSchema).parse(JSON.parse(text));
        } catch {
          return undefined;
        }
      },
      () => undefined,
    );
    this.selection = [...new Set(saved ?? this.selectionFromSnapshot)].filter(
      (id) => this.photos.has(id),
    );
    const checked = await Promise.all(
      [...this.photos.values()].map(async (p) => ({
        id: p.id,
        missing: !(await access(p.path).then(
          () => true,
          () => false,
        )),
      })),
    );
    for (const { id, missing } of checked) {
      const photo = this.photos.get(id)!;
      if (Boolean(photo.missing) !== missing)
        this.photos.set(id, Object.freeze({ ...photo, missing }));
    }
  }
  /** Replays journal lines of the snapshot's epoch; stops at the first torn or invalid line. */
  private async replayJournal(): Promise<number> {
    let text: string;
    try {
      text = await readFile(this.journalPath, "utf8");
    } catch {
      return 0;
    }
    let applied = 0;
    for (const line of text.split("\n")) {
      if (!line) continue;
      let entry: JournalEntry;
      try {
        entry = journalEntrySchema.parse(JSON.parse(line));
      } catch {
        break;
      }
      if (entry.e !== this.epoch) continue;
      for (const id of entry.rm) this.photos.delete(id);
      for (const photo of entry.up)
        this.photos.set(photo.id, Object.freeze(photo));
      if (entry.at)
        this.photos = reinsert(this.photos, new Map(Object.entries(entry.at)));
      this.activity = [entry.a, ...this.activity].slice(0, 200);
      applied++;
    }
    return applied;
  }
  async idle() {
    await this.tail;
    await this.flushSelection();
  }
  /** Drains the queue and folds the journal into catalog.json; call before quitting. */
  async close() {
    await this.idle();
    this.clearCheckpointTimer();
    if (this.journalDirty || this.journalEntries) await this.checkpoint();
    await this.flushSelection();
  }
  /** Writes catalog.json now (queued behind in-flight mutations). */
  checkpoint(): Promise<void> {
    const run = this.tail.then(() => this.checkpointNow());
    this.tail = run.catch(() => {});
    return run;
  }
  private clearCheckpointTimer() {
    if (this.checkpointTimer) clearTimeout(this.checkpointTimer);
    this.checkpointTimer = undefined;
  }
  private scheduleCheckpoint() {
    if (this.checkpointTimer) return;
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = undefined;
      void this.checkpoint().catch((error) =>
        console.error("Catalog checkpoint failed:", (error as Error).message),
      );
    }, CHECKPOINT_IDLE_MS);
    this.checkpointTimer.unref?.();
  }
  /**
   * Photos are shared with the caller and frozen: committed records are only
   * ever replaced, so reading the state costs O(photos) pointer copies.
   */
  state(): AppState {
    return {
      photos: [...this.photos.values()],
      selection: [...this.selection],
      activity: [...this.activity],
      jobs: structuredClone(this.jobs),
    };
  }
  /**
   * Re-checks whether originals still exist (all photos, or the given ids).
   * In-memory only: `missing` is derived from the disk, never an edit, so it
   * writes nothing and adds no activity. Emits one change if any flag moved.
   */
  async refreshMissing(ids?: string[]): Promise<string[]> {
    const wanted = ids ? new Set(ids) : undefined;
    const targets = [...this.photos.values()].filter(
      (p) => !wanted || wanted.has(p.id),
    );
    const checked = await Promise.all(
      targets.map(async (p) => ({
        id: p.id,
        path: p.path,
        missing: !(await access(p.path).then(
          () => true,
          () => false,
        )),
      })),
    );
    const changed: string[] = [];
    for (const result of checked) {
      const live = this.photos.get(result.id);
      // A relink that landed during the check wins over a stale answer.
      if (!live || live.path !== result.path) continue;
      if (Boolean(live.missing) !== result.missing) {
        this.photos.set(
          live.id,
          Object.freeze({ ...live, missing: result.missing }),
        );
        changed.push(live.id);
      }
    }
    if (changed.length) this.emit("change", { kind: "missing" });
    return changed;
  }
  private scheduleSelectionSave() {
    this.selectionDirty = true;
    if (this.selectionTimer) return;
    this.selectionTimer = setTimeout(() => {
      this.selectionTimer = undefined;
      void this.flushSelection();
    }, SELECTION_SAVE_DELAY_MS);
    this.selectionTimer.unref?.();
  }
  private async flushSelection() {
    if (this.selectionTimer) {
      clearTimeout(this.selectionTimer);
      this.selectionTimer = undefined;
    }
    this.selectionWrite = this.selectionWrite.then(async () => {
      if (!this.selectionDirty) return;
      this.selectionDirty = false;
      const temp = `${this.selectionPath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(this.selection), { mode: 0o600 });
        await rename(temp, this.selectionPath);
      } catch (error) {
        // Selection is convenience state; losing it must never fail a command.
        console.error(
          "Selection could not be saved:",
          (error as Error).message,
        );
      } finally {
        await unlink(temp).catch(() => {});
      }
    });
    await this.selectionWrite;
  }
  photo(id: string): Photo {
    const p = this.photos.get(id);
    if (!p) throw new Error(`NOT_FOUND: Photo ${id}`);
    return structuredClone(p);
  }
  photoIds(): string[] {
    return [...this.photos.keys()];
  }
  private mutate<T>(
    action: string,
    source: string,
    fn: (draft: Draft) => T | Promise<T>,
    afterCommit?: (result: T) => void,
  ): Promise<T> {
    const run = this.tail.then(async () => {
      const draft = new Draft(this.photos);
      const result = await fn(draft);
      const entry = {
        id: randomUUID(),
        time: new Date().toISOString(),
        source,
        action,
      };
      const up: Photo[] = [];
      const rm: string[] = [];
      for (const [id, photo] of draft.changed) {
        if (photo) up.push(photo);
        else if (this.photos.has(id)) rm.push(id);
      }
      const at = draft.slots.size ? Object.fromEntries(draft.slots) : undefined;
      await this.appendJournal({
        e: this.epoch,
        a: entry,
        up,
        rm,
        ...(at ? { at } : {}),
      });
      // Durable: commit to memory. Committed photos are frozen and replaced.
      const removedEntries: RemovedBatch["entries"] = [];
      if (rm.length) {
        const order = [...this.photos.keys()];
        for (const id of rm)
          removedEntries.push({
            photo: this.photos.get(id)!,
            index: order.indexOf(id),
          });
      }
      for (const id of rm) this.photos.delete(id);
      for (const photo of up) this.photos.set(photo.id, Object.freeze(photo));
      if (at) this.photos = reinsert(this.photos, draft.slots);
      if (removedEntries.length) {
        this.trash.push({ entries: removedEntries });
        this.trash = this.trash.slice(-MAX_TRASHED_BATCHES);
      }
      this.activity = [entry, ...this.activity].slice(0, 200);
      if (rm.length)
        this.selection = this.selection.filter((id) => this.photos.has(id));
      afterCommit?.(result);
      // Selection is persisted lazily on its own; a mutation is a natural
      // point to make sure the latest value is durable with it.
      if (rm.length) this.selectionDirty = true;
      if (this.selectionDirty) await this.flushSelection();
      this.emit("change");
      return result;
    });
    this.tail = run
      .then(
        () =>
          this.journalEntries >= CHECKPOINT_ENTRIES ||
          this.journalBytes >= CHECKPOINT_BYTES
            ? this.checkpointNow()
            : this.scheduleCheckpoint(),
        () => {},
      )
      .catch((error) =>
        console.error("Catalog checkpoint failed:", (error as Error).message),
      );
    return run;
  }
  /** Appends one durable line. A failed append forces a fresh snapshot before the next edit. */
  private async appendJournal(entry: JournalEntry) {
    if (this.journalDirty) await this.checkpointNow();
    const line = `${JSON.stringify(entry)}\n`;
    try {
      const handle = await openFile(this.journalPath, "a", 0o600);
      try {
        await handle.appendFile(line);
        await handle.datasync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      this.journalDirty = true;
      throw error;
    }
    this.journalEntries++;
    this.journalBytes += line.length;
  }
  private async checkpointNow() {
    this.clearCheckpointTimer();
    await this.writeSnapshot(true);
  }
  /**
   * Atomically replaces catalog.json with the in-memory catalog under a new
   * epoch, then discards the journal. The previous snapshot becomes .bak.
   */
  private async writeSnapshot(keepBackup: boolean) {
    const epoch = randomUUID();
    const temp = `${this.catalogPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(
        temp,
        JSON.stringify({
          version: 1,
          epoch,
          photos: [...this.photos.values()],
          selection: this.selection,
          activity: this.activity,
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
    this.epoch = epoch;
    this.journalEntries = 0;
    this.journalBytes = 0;
    this.journalDirty = false;
    await unlink(this.journalPath).catch(() => {});
  }
  /** Files inspected so far by an import in progress (inspection dominates import time). */
  importProgress(): { done: number; total: number } | null {
    return this.importing && { ...this.importing };
  }
  async importPaths(inputs: string[], source = "UI") {
    z.array(z.string().min(1)).min(1).max(500).parse(inputs);
    const candidates: string[] = [];
    const visited = new Set<string>();
    const errors: { path: string; message: string }[] = [];
    const walk = async (input: string, explicit = false): Promise<void> => {
      try {
        const canonical = await realpath(input);
        if (visited.has(canonical)) return;
        visited.add(canonical);
        const info = await stat(canonical);
        if (info.isDirectory()) {
          for (const item of await readdir(canonical, {
            withFileTypes: true,
          })) {
            if (item.isSymbolicLink()) continue;
            await walk(path.join(canonical, item.name));
          }
        } else if (extensions.has(path.extname(canonical).toLowerCase())) {
          if (candidates.length >= MAX_PHOTO_BATCH_SIZE)
            throw new Error(
              `Import limit: choose at most ${MAX_PHOTO_BATCH_SIZE.toLocaleString("en-US")} photos at a time`,
            );
          candidates.push(canonical);
        } else if (explicit)
          errors.push({
            path: input,
            message:
              "Unsupported format. Choose JPEG, PNG, WebP, single-page TIFF or camera RAW.",
          });
      } catch (e) {
        errors.push({ path: input, message: (e as Error).message });
      }
    };
    for (const input of inputs) await walk(input, true);
    const inspected: Photo[] = [];
    const known = new Set([...this.photos.values()].map((p) => p.path));
    const pending = candidates.filter((file) => !known.has(file));
    let done = 0;
    this.importing = { done, total: pending.length };
    try {
      for (const file of pending) {
        try {
          const info = await inspectImage(file);
          const fileStat = await stat(file);
          inspected.push({
            ...info,
            id: randomUUID(),
            path: file,
            name: path.basename(file),
            folder: path.dirname(file),
            importedAt: new Date().toISOString(),
            modifiedAt: fileStat.mtime.toISOString(),
            rating: 0,
            favorite: false,
            recipe: neutralRecipe(),
            revision: 0,
            history: [],
            future: [],
          });
        } catch (e) {
          errors.push({ path: file, message: (e as Error).message });
        }
        this.importing = {
          done: ++done,
          total: pending.length,
        };
      }
    } finally {
      this.importing = null;
    }
    return this.mutate("Import photos", source, (draft) => {
      const paths = draft.paths();
      const imported = inspected.filter((p) => !paths.has(p.path));
      for (const photo of imported) draft.add(photo);
      return { imported: imported.map((p) => p.id), errors };
    });
  }
  async edit(requests: EditRequest[], source = "UI") {
    const edits = editSchema.parse(requests);
    if (new Set(edits.map((e) => e.id)).size !== edits.length)
      throw new Error("INVALID_ARGUMENT: Duplicate photo IDs");
    return this.mutate(`Edit ${edits.length} photo(s)`, source, (draft) => {
      const targets = edits.map((e) => {
        const p = draft.get(e.id);
        if (!p) throw new Error(`NOT_FOUND: Photo ${e.id}`);
        if (p.revision !== e.expectedRevision)
          throw new Error(
            `CONFLICT: ${p.name} is revision ${p.revision}; reload before editing`,
          );
        const geometry = [
          "rotation",
          "straighten",
          "flipX",
          "flipY",
          "lensProfile",
          "lensDistortion",
          "lensRed",
          "lensBlue",
        ].some(
          (k) =>
            k in e.patch &&
            JSON.stringify(e.patch[k as keyof Recipe]) !==
              JSON.stringify(p.recipe[k as keyof Recipe]),
        );
        const recipe = recipeSchema.parse({
          ...p.recipe,
          ...(geometry ? { crop: null } : {}),
          ...e.patch,
        });
        return { p, recipe };
      });
      return targets.map(({ p: committed, recipe }) => {
        const p = draft.edit(committed.id)!;
        p.history.push(p.recipe);
        p.history = p.history.slice(-100);
        p.future = [];
        p.recipe = recipe;
        p.revision++;
        return { id: p.id, revision: p.revision };
      });
    });
  }
  async history(
    id: string,
    expectedRevision: number,
    direction: "undo" | "redo",
    source = "UI",
  ) {
    z.number().int().nonnegative().parse(expectedRevision);
    z.enum(["undo", "redo"]).parse(direction);
    return this.mutate(direction, source, (draft) => {
      const p = draft.edit(id);
      if (!p) throw new Error("NOT_FOUND: Photo");
      if (p.revision !== expectedRevision)
        throw new Error("CONFLICT: Reload the photo before changing history");
      const from = direction === "undo" ? p.history : p.future;
      const to = direction === "undo" ? p.future : p.history;
      const recipe = from.pop();
      if (!recipe) throw new Error(`EMPTY_HISTORY: Nothing to ${direction}`);
      to.push(p.recipe);
      p.recipe = recipe;
      p.revision++;
      return { id, revision: p.revision };
    });
  }
  async metadata(id: string, patch: MetadataPatch, source = "UI") {
    await this.metadataMany([id], patch, source);
  }
  async metadataMany(ids: string[], patch: MetadataPatch, source = "UI") {
    const requested = z
      .array(idSchema)
      .min(1)
      .max(MAX_PHOTO_BATCH_SIZE)
      .parse(ids);
    if (new Set(requested).size !== requested.length)
      throw new Error("INVALID_ARGUMENT: Duplicate photo IDs");
    const valid = metadataPatchSchema.parse(patch);
    return this.mutate("Update photo metadata", source, (draft) => {
      const missing = requested.find((photoId) => !draft.get(photoId));
      if (missing) throw new Error(`NOT_FOUND: Photo ${missing}`);
      for (const photoId of requested)
        Object.assign(draft.edit(photoId)!, valid);
      return requested;
    });
  }
  /**
   * Selection is session state, not an edit: it updates memory immediately,
   * adds no activity row, never rewrites the catalog, and is persisted lazily
   * (debounced) to its own small file.
   */
  async select(ids: string[], source = "UI") {
    z.array(idSchema).max(MAX_PHOTO_BATCH_SIZE).parse(ids);
    if (ids.some((id) => !this.photos.has(id)))
      throw new Error("NOT_FOUND: Selection contains missing photo");
    this.selection = [...new Set(ids)];
    this.scheduleSelectionSave();
    this.emit("change", { kind: "selection", source } satisfies ChangeEvent);
  }
  async removeFromLibrary(ids: string[], source = "UI") {
    const requested = [
      ...new Set(z.array(idSchema).min(1).max(MAX_PHOTO_BATCH_SIZE).parse(ids)),
    ];
    return this.mutate(
      `Remove ${requested.length} photo(s) from library`,
      source,
      (draft) => {
        const missing = requested.find((id) => !draft.get(id));
        if (missing) throw new Error(`NOT_FOUND: Photo ${missing}`);
        for (const id of requested) draft.remove(id);
        return requested;
      },
    );
  }
  /**
   * Undo for `removeFromLibrary`: puts the photos (with their recipes and
   * history) back at their old positions. Removals stay restorable for the
   * rest of the session (the most recent few batches).
   */
  async restoreToLibrary(ids: string[], source = "UI") {
    const requested = new Set(
      z.array(idSchema).min(1).max(MAX_PHOTO_BATCH_SIZE).parse(ids),
    );
    return this.mutate(
      `Restore ${requested.size} photo(s) to library`,
      source,
      (draft) => {
        const found = new Map<string, { photo: Photo; index: number }>();
        for (const batch of this.trash)
          for (const e of batch.entries)
            if (requested.has(e.photo.id)) found.set(e.photo.id, e);
        const lost = [...requested].find((id) => !found.has(id));
        if (lost)
          throw new Error(`NOT_FOUND: Photo ${lost} can no longer be restored`);
        const taken = draft.paths();
        for (const { photo } of found.values()) {
          if (taken.has(photo.path))
            throw new Error(
              `ALREADY_IMPORTED: ${photo.name} was imported again`,
            );
          if (draft.get(photo.id))
            throw new Error(`ALREADY_RESTORED: ${photo.name}`);
        }
        for (const { photo, index } of found.values()) {
          draft.add(photo);
          draft.slots.set(photo.id, index);
        }
        return [...requested];
      },
      (restored) => this.afterRestore(restored),
    );
  }
  /** Takes restored photos out of the trash. */
  private afterRestore(ids: string[]) {
    const restored = new Set(ids);
    this.trash = this.trash
      .map((batch) => ({
        entries: batch.entries.filter((e) => !restored.has(e.photo.id)),
      }))
      .filter((batch) => batch.entries.length);
  }
  photosByIds(ids: string[]): Photo[] {
    const requested = z
      .array(idSchema)
      .min(1)
      .max(MAX_PHOTO_BATCH_SIZE)
      .parse(ids);
    return requested.map((id) => {
      const photo = this.photos.get(id);
      if (!photo) throw new Error(`NOT_FOUND: Photo ${id}`);
      return structuredClone(photo);
    });
  }
  async relink(id: string, newPath: string) {
    const canonical = await realpath(newPath);
    const info = await inspectImage(canonical);
    const fileStat = await stat(canonical);
    return this.mutate("Relink original", "UI", (draft) => {
      const p = draft.edit(id);
      if (!p) throw new Error("NOT_FOUND: Photo");
      if (draft.paths(id).has(canonical))
        throw new Error(
          "ALREADY_IMPORTED: That original belongs to another photo",
        );
      Object.assign(p, info, {
        path: canonical,
        name: path.basename(canonical),
        folder: path.dirname(canonical),
        modifiedAt: fileStat.mtime.toISOString(),
        missing: false,
      });
      p.history.push(p.recipe);
      p.history = p.history.slice(-100);
      p.recipe = { ...p.recipe, crop: null };
      p.future = [];
      p.revision++;
    });
  }
}
