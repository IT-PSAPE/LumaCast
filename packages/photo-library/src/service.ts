import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  realpath,
  stat,
  access,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  neutralRecipe,
  recipeSchema,
  metadataPatchSchema,
  geometryChanged,
  MAX_PHOTO_BATCH_SIZE,
  type Photo,
  type AppState,
  type AppDelta,
  type EditRequest,
  type MetadataPatch,
  type ExportJob,
  type RemovedBatch,
} from "@lumacast/photo-model";
import { inspectImage } from "@lumacast/photo-imaging";
import { editSchema, idSchema, type JournalEntry } from "./catalog-schema.js";
import { CatalogFiles, type Snapshot } from "./catalog-files.js";
import { ChangeLog } from "./change-log.js";
import { Draft, reinsert } from "./draft.js";
import { collectImportCandidates } from "./import-scan.js";
import { diffPhoto } from "./journal-delta.js";
import { RemovedTrash } from "./removed-trash.js";

/** Checkpoint when the journal holds this many entries or bytes. */
const CHECKPOINT_ENTRIES = 200;
const CHECKPOINT_BYTES = 8 * 1024 * 1024;
/**
 * While the app is idle, a journal smaller than this waits for the next quit or
 * launch instead of rewriting the whole catalog to fold it in.
 */
const FOLD_MIN_ENTRIES = 25;
const FOLD_MIN_BYTES = 256 * 1024;
/** Checkpoint this long after the last mutation, when the journal is worth folding. */
const CHECKPOINT_IDLE_MS = 30_000;
/** Selection is session state: written lazily to its own small file. */
const SELECTION_SAVE_DELAY_MS = 500;
export type ChangeEvent =
  | { kind: "jobs" }
  | { kind: "selection"; source: string }
  | { kind: "missing" };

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

export class PhotoService extends EventEmitter {
  private readonly files: CatalogFiles;
  private readonly trash: RemovedTrash;
  private recoveredFrom: string | undefined;
  private restoreKind: "damaged" | "missing" | undefined;
  private selection: string[] = [];
  private selectionFromSnapshot: string[] = [];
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
  private readonly changes = new ChangeLog();
  private importing: { done: number; total: number } | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  readonly jobs: ExportJob[] = [];
  private constructor(
    readonly catalogPath: string,
    private readonly inspect: typeof inspectImage,
  ) {
    super();
    this.files = new CatalogFiles(catalogPath);
    this.trash = new RemovedTrash(this.files.trashPath);
  }
  get selectionPath() {
    return this.files.selectionPath;
  }
  get journalPath() {
    return this.files.journalPath;
  }
  static async open(
    catalogPath: string,
    inspect: typeof inspectImage = inspectImage,
  ) {
    const s = new PhotoService(catalogPath, inspect);
    await mkdir(path.dirname(catalogPath), { recursive: true });
    await s.trash.load();
    let snapshot: Snapshot;
    try {
      snapshot = await s.files.readSnapshot();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        return s.restoreMissing();
      return s.recover(e as Error);
    }
    s.adopt(snapshot);
    const replay = await s.files.replayJournal({
      epoch: s.epoch,
      photos: s.photos,
      activity: s.activity,
    });
    s.photos = replay.photos;
    s.activity = replay.activity;
    s.journalEntries = replay.applied;
    s.journalBytes = replay.bytes;
    await s.finishLoad();
    // A replayed or torn journal, or a snapshot without an epoch (older
    // catalogs), is folded into a fresh snapshot before the first mutation.
    if (replay.applied || replay.torn || !snapshot.hadEpoch)
      await s.checkpointNow();
    return s;
  }
  /** First launch: write an empty snapshot so the journal always has a base. */
  private async startEmpty(): Promise<PhotoService> {
    await this.checkpointNow();
    return this;
  }
  /**
   * No catalog.json. A first launch has nothing to restore; if a backup
   * exists, the catalog was deleted or lost, so restore the backup.
   */
  private async restoreMissing(): Promise<PhotoService> {
    let backup: Snapshot;
    try {
      backup = await this.files.readBackup();
    } catch {
      return this.startEmpty();
    }
    this.adopt(backup);
    await this.finishLoad();
    await this.checkpointNow();
    this.recoveredFrom = this.files.backupPath;
    this.restoreKind = "missing";
    return this;
  }
  /**
   * The catalog could not be read. Restores the last backup when it is valid
   * (the damaged file is set aside, never deleted); otherwise throws
   * `CatalogDamagedError`, which the host resolves with `startFresh`.
   */
  private async recover(cause: Error): Promise<PhotoService> {
    let backup: Snapshot;
    try {
      backup = await this.files.readBackup();
    } catch {
      throw new CatalogDamagedError(
        `Cannot load catalog: ${cause.message}`,
        this.catalogPath,
      );
    }
    this.adopt(backup);
    await this.finishLoad();
    const damagedPath = await this.files.setAsideDamaged();
    await this.writeSnapshot(false);
    this.recoveredFrom = damagedPath;
    this.restoreKind = "damaged";
    return this;
  }
  /** Sets the damaged catalog and its backup aside, then opens an empty catalog. */
  static async startFresh(
    catalogPath: string,
    inspect: typeof inspectImage = inspectImage,
  ) {
    await CatalogFiles.setAsideAll(catalogPath);
    return PhotoService.open(catalogPath, inspect);
  }
  /** Where the damaged catalog was set aside when this session restored a backup. */
  get restoredFrom(): string | undefined {
    return this.recoveredFrom;
  }
  /** Whether the restored catalog was damaged (set aside) or missing (backup used). */
  get restoredBecause(): "damaged" | "missing" | undefined {
    return this.restoreKind;
  }
  /** Adopts a validated snapshot as the in-memory catalog. */
  private adopt(snapshot: Snapshot) {
    this.photos = snapshot.photos;
    this.selectionFromSnapshot = snapshot.selection;
    this.activity = snapshot.activity;
    this.epoch = snapshot.epoch;
    this.journalEntries = 0;
    this.journalBytes = 0;
  }
  private async missingFlags(
    photos: Iterable<Photo>,
  ): Promise<{ id: string; path: string; missing: boolean }[]> {
    return Promise.all(
      [...photos].map(async (p) => ({
        id: p.id,
        path: p.path,
        missing: !(await access(p.path).then(
          () => true,
          () => false,
        )),
      })),
    );
  }
  /** Applies the selection file and checks which originals still exist. */
  private async finishLoad() {
    const saved = await this.files.readSelection();
    this.selection = [...new Set(saved ?? this.selectionFromSnapshot)].filter(
      (id) => this.photos.has(id),
    );
    for (const { id, missing } of await this.missingFlags(this.photos.values())) {
      const photo = this.photos.get(id)!;
      if (Boolean(photo.missing) !== missing)
        this.photos.set(id, Object.freeze({ ...photo, missing }));
    }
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
  /** Whether the journal is too small to be worth rewriting the whole catalog for while the app is idle. */
  private journalIsSmall() {
    return (
      this.journalEntries < FOLD_MIN_ENTRIES &&
      this.journalBytes < FOLD_MIN_BYTES
    );
  }
  private clearCheckpointTimer() {
    if (this.checkpointTimer) clearTimeout(this.checkpointTimer);
    this.checkpointTimer = undefined;
  }
  private scheduleCheckpoint() {
    if (this.checkpointTimer) return;
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = undefined;
      // Rewriting every photo to fold a handful of small lines is not worth it.
      if (this.journalIsSmall() && !this.journalDirty) return;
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
   * What changed since `since` (a version this instance returned earlier), so
   * a client updates only the photos that moved. Falls back to the full state
   * when the client has none or its version is no longer covered by the log.
   */
  delta(since?: number): AppDelta {
    const base = {
      version: this.changes.version,
      selection: [...this.selection],
      activity: [...this.activity],
      jobs: structuredClone(this.jobs),
    };
    const changed = this.changes.since(since);
    if (!changed)
      return { ...base, full: this.state(), upserts: [], removed: [], order: null };
    return {
      ...base,
      full: null,
      upserts: [...changed.upserts].flatMap((id) => {
        const photo = this.photos.get(id);
        return photo ? [photo] : [];
      }),
      removed: [...changed.removed],
      order: changed.membership ? [...this.photos.keys()] : null,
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
    const changed: string[] = [];
    for (const result of await this.missingFlags(targets)) {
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
    if (changed.length) {
      this.changes.record(changed, [], false);
      this.emit("change", { kind: "missing" });
    }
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
      try {
        await this.files.writeSelection(this.selection);
      } catch (error) {
        // Selection is convenience state; losing it must never fail a command.
        console.error(
          "Selection could not be saved:",
          (error as Error).message,
        );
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
      // A photo the catalog already holds is journaled as the fields that
      // changed; a new one (import, restore) as a whole record.
      const journaled: JournalEntry["up"] = [];
      for (const photo of up) {
        const committed = this.photos.get(photo.id);
        if (!committed) journaled.push(photo);
        else {
          const patch = diffPhoto(committed, photo);
          if (patch) journaled.push(patch);
        }
      }
      const at = draft.slots.size ? Object.fromEntries(draft.slots) : undefined;
      await this.appendJournal({
        e: this.epoch,
        a: entry,
        up: journaled,
        rm,
        ...(at ? { at } : {}),
      });
      // Durable: commit to memory. Committed photos are frozen and replaced.
      const removedEntries: { photo: Photo; index: number }[] = [];
      if (rm.length) {
        const order = [...this.photos.keys()];
        for (const id of rm)
          removedEntries.push({
            photo: this.photos.get(id)!,
            index: order.indexOf(id),
          });
      }
      const added = up.some((photo) => !this.photos.has(photo.id));
      for (const id of rm) this.photos.delete(id);
      for (const photo of up) this.photos.set(photo.id, Object.freeze(photo));
      if (at) this.photos = reinsert(this.photos, draft.slots);
      this.changes.record(
        up.map((photo) => photo.id),
        rm,
        added || rm.length > 0 || at !== undefined,
      );
      if (removedEntries.length) this.trash.record(removedEntries);
      this.activity = [entry, ...this.activity].slice(0, 200);
      if (rm.length)
        this.selection = this.selection.filter((id) => this.photos.has(id));
      afterCommit?.(result);
      if (afterCommit || removedEntries.length) await this.saveTrash();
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
  /** Persists the removed-photos trash. Failing only costs undo across a restart, never the edit. */
  private async saveTrash() {
    try {
      await this.trash.save();
    } catch (error) {
      console.error(
        "Removed photos could not be saved:",
        (error as Error).message,
      );
    }
  }
  /** Appends one durable line. A failed append forces a fresh snapshot before the next edit. */
  private async appendJournal(entry: JournalEntry) {
    if (this.journalDirty) await this.checkpointNow();
    const line = `${JSON.stringify(entry)}\n`;
    try {
      await this.files.appendJournal(line);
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
  /** Writes catalog.json under a new epoch and discards the journal. */
  private async writeSnapshot(keepBackup: boolean) {
    this.epoch = await this.files.writeSnapshot(
      {
        photos: this.photos.values(),
        selection: this.selection,
        activity: this.activity,
      },
      keepBackup,
    );
    this.journalEntries = 0;
    this.journalBytes = 0;
    this.journalDirty = false;
  }
  /** Files inspected so far by an import in progress (inspection dominates import time). */
  importProgress(): { done: number; total: number } | null {
    return this.importing && { ...this.importing };
  }
  async importPaths(inputs: string[], source = "UI") {
    z.array(z.string().min(1)).min(1).max(500).parse(inputs);
    const { candidates, errors } = await collectImportCandidates(inputs);
    const inspected: Photo[] = [];
    const known = new Set([...this.photos.values()].map((p) => p.path));
    const pending = candidates.filter((file) => !known.has(file));
    let done = 0;
    this.importing = { done, total: pending.length };
    try {
      for (const file of pending) {
        try {
          const info = await this.inspect(file);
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
        const recipe = recipeSchema.parse({
          ...p.recipe,
          ...(geometryChanged(e.patch, p.recipe) ? { crop: null } : {}),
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
  /** Removals that can still be undone (30 days, across restarts), newest first. */
  removedBatches(): RemovedBatch[] {
    return this.trash.list();
  }
  /**
   * Undo for `removeFromLibrary`: puts the photos (with their recipes and
   * history) back at their old positions. Removals stay restorable for 30 days,
   * including after a restart.
   */
  async restoreToLibrary(ids: string[], source = "UI") {
    const requested = new Set(
      z.array(idSchema).min(1).max(MAX_PHOTO_BATCH_SIZE).parse(ids),
    );
    const restored = await this.mutate(
      `Restore ${requested.size} photo(s) to library`,
      source,
      (draft) => {
        const found = this.trash.find(requested);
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
      (ids) => this.trash.take(new Set(ids)),
    );
    // The original may have moved while the photo was out of the library.
    await this.refreshMissing(restored);
    return restored;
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
    const info = await this.inspect(canonical);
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
