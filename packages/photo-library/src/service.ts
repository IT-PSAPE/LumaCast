import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  asArrived,
  autoSettingsSchema,
  cropAfter,
  metadataPatchSchema,
  MAX_PHOTO_BATCH_SIZE,
  type AppDelta,
  type AppState,
  type AutoJob,
  type AutoLight,
  type EditRequest,
  type ExportJob,
  type ImportJob,
  type MetadataPatch,
  type Photo,
  type Recipe,
  type RemovedBatch,
  type Shoot,
} from "@lumacast/photo-model";
import { editSchema, idSchema, shootNameSchema, type ImportNote, type JournalEntry } from "./catalog-schema.js";
import { CatalogFiles, type Snapshot } from "./catalog-files.js";
import { ChangeLog } from "./change-log.js";
import { Draft } from "./draft.js";
import { editLabel, metadataLabel, plural } from "./labels.js";
import { RemovedTrash } from "./removed-trash.js";
import { adoptShoots, byCreation, inOrder } from "./shoots.js";
import { Originals, sameInPlace } from "./identity.js";
import { sameFile } from "./same-file.js";
import { diffPhoto, same } from "./stored-photo.js";
import { changeOf, UndoStack, type Change } from "./undo.js";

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
/** Absent for a change a person or the assistant made. */
export type ChangeEvent = { kind: "jobs" | "background" } | { kind: "selection"; source: string };

type Mutation = {
  source?: string;
  /** Listed as activity. Background work has none. */
  action?: string;
  /** Makes the change one undo step; steps of one `group` are joined. */
  undo?: { label: string; group?: string | undefined };
  afterCommit?: () => void;
};
export type EditOptions = {
  source?: string;
  label?: string;
  group?: string | undefined;
  /** Auto's own light, noted so that a later run knows it is not a person's. */
  autoLight?: AutoLight | undefined;
};
/** The same list when nothing goes. */
const without = <T>(list: readonly T[], goes: (item: T) => boolean): readonly T[] => (list.some(goes) ? list.filter((item) => !goes(item)) : list);
const idsSchema = z.array(idSchema).min(1).max(MAX_PHOTO_BATCH_SIZE).transform((ids) => [...new Set(ids)]);

/** The catalog is unreadable and no usable backup exists; `PhotoService.startFresh` resolves it. */
export class CatalogDamagedError extends Error {
  readonly code = "CATALOG_DAMAGED";
  constructor(message: string, readonly catalogPath: string) {
    super(message);
  }
}

/** The catalog: photos, shoots and their edits, kept in memory and on disk. Knows nothing about pictures. */
export class PhotoService extends EventEmitter {
  private readonly files: CatalogFiles;
  private readonly trash: RemovedTrash;
  private recoveredFrom: string | undefined;
  private restoreKind: "damaged" | "missing" | undefined;
  private selection: string[] = [];
  private selectionTimer: ReturnType<typeof setTimeout> | undefined;
  private selectionDirty = false;
  private selectionWrite: Promise<void> = Promise.resolve();
  /** Committed photos in display order; entries are frozen and replaced, never mutated. */
  private photos = new Map<string, Photo>();
  private shoots: readonly Shoot[] = [];
  /** Imports that are not over, across restarts. */
  private imports: readonly ImportNote[] = [];
  /** How far the ones of this session are that run or wait for their turn. */
  readonly importing = new Map<string, Pick<ImportJob, "done" | "total">>();
  private activity: AppState["activity"] = [];
  private epoch: string = randomUUID();
  private journalEntries = 0;
  private journalBytes = 0;
  private journalDirty = false;
  private checkpointTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly changes = new ChangeLog();
  private readonly undoStack = new UndoStack();
  private tail: Promise<unknown> = Promise.resolve();
  readonly jobs: ExportJob[] = [];
  auto: AutoJob | null = null;

  private constructor(readonly catalogPath: string) {
    super();
    this.files = new CatalogFiles(catalogPath);
    this.trash = new RemovedTrash(this.files.trashPath);
  }
  static async open(catalogPath: string) {
    const s = new PhotoService(catalogPath);
    await mkdir(path.dirname(catalogPath), { recursive: true });
    await s.trash.load();
    let snapshot: Snapshot;
    try {
      snapshot = await s.files.readSnapshot();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return s.restoreMissing();
      return s.recover(e as Error);
    }
    const replay = await s.files.replayJournal(snapshot);
    await s.adopt({ ...snapshot, ...replay });
    s.journalEntries = replay.applied;
    s.journalBytes = replay.bytes;
    // A journal is folded into a fresh snapshot before the first mutation.
    if (replay.applied || replay.torn || snapshot.old) await s.checkpointNow();
    return s;
  }
  /**
   * No catalog.json. A first launch has nothing to restore and starts empty; if
   * a backup exists, the catalog was deleted or lost, so restore the backup.
   */
  private async restoreMissing(): Promise<PhotoService> {
    let backup: Snapshot | undefined;
    try {
      backup = await this.files.readBackup();
    } catch {
      /* First launch. */
    }
    if (backup) {
      await this.adopt(backup);
      this.recoveredFrom = this.files.backupPath;
      this.restoreKind = "missing";
    }
    await this.checkpointNow();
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
      throw new CatalogDamagedError(`Cannot load catalog: ${cause.message}`, this.catalogPath);
    }
    await this.adopt(backup);
    this.recoveredFrom = await this.files.setAsideDamaged();
    this.restoreKind = "damaged";
    await this.writeSnapshot(false);
    return this;
  }
  /** Sets the damaged catalog and its backup aside, then opens an empty catalog. */
  static async startFresh(catalogPath: string) {
    await CatalogFiles.setAsideAll(catalogPath);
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
  private async adopt(snapshot: Snapshot) {
    if (snapshot.old) await this.files.keepOld();
    const { moved, added } = adoptShoots(snapshot.photos.values(), snapshot.shoots);
    for (const photo of moved) snapshot.photos.set(photo.id, photo);
    this.shoots = byCreation([...snapshot.shoots, ...added]);
    this.photos = inOrder(snapshot.photos.values(), this.shoots);
    this.imports = snapshot.imports;
    this.activity = snapshot.activity;
    this.epoch = snapshot.epoch;
    const selection = (await this.files.readSelection()) ?? snapshot.selection;
    this.selection = [...new Set(selection)].filter((id) => this.photos.has(id));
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
    return this.journalEntries < FOLD_MIN_ENTRIES && this.journalBytes < FOLD_MIN_BYTES;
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
      void this.checkpoint().catch((error) => console.error("Catalog checkpoint failed:", (error as Error).message));
    }, CHECKPOINT_IDLE_MS);
    this.checkpointTimer.unref?.();
  }

  private present() {
    return {
      shoots: [...this.shoots],
      selection: [...this.selection],
      jobs: structuredClone(this.jobs),
      auto: this.auto && { ...this.auto },
      imports: this.imports.map(({ id, shootId, folder, done, total, cards, diskFull }): ImportJob => ({
        id, shootId, folder, done, total, running: this.importing.has(id), ...(cards?.length && { copying: true }), ...(diskFull && { diskFull }), ...this.importing.get(id),
      })),
      history: this.undoStack.state(),
      activity: [...this.activity],
    };
  }
  /**
   * Photos are shared with the caller and frozen: committed records are only
   * ever replaced, so reading the state costs O(photos) pointer copies.
   */
  state(): AppState {
    return { ...this.present(), photos: [...this.photos.values()] };
  }
  /**
   * What changed since `since` (a version this instance returned earlier), so
   * a client updates only the photos that moved. Falls back to the full state
   * when the client has none or its version is no longer covered by the log.
   */
  delta(since?: number): AppDelta {
    const base = { version: this.changes.version, ...this.present() };
    const changed = this.changes.since(since);
    if (!changed) return { ...base, full: this.state(), upserts: [], removed: [], order: null };
    return {
      ...base,
      full: null,
      upserts: [...changed.upserts].flatMap((id) => this.photos.get(id) ?? []),
      removed: [...changed.removed],
      order: changed.membership ? [...this.photos.keys()] : null,
    };
  }
  has(id: string): boolean {
    return this.photos.has(id);
  }
  photo(id: string): Photo {
    const photo = this.photos.get(id);
    if (!photo) throw new Error(`NOT_FOUND: Photo ${id}`);
    return photo;
  }
  photosByIds(ids: string[]): Photo[] {
    return idsSchema.parse(ids).map((id) => this.photo(id));
  }
  allPhotos(): Photo[] {
    return [...this.photos.values()];
  }
  shoot(id: string): Shoot {
    const shoot = this.shoots.find((s) => s.id === id);
    if (!shoot) throw new Error(`NOT_FOUND: Shoot ${id}`);
    return shoot;
  }
  get version() {
    return this.changes.version;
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
    if (this.selectionTimer) clearTimeout(this.selectionTimer);
    this.selectionTimer = undefined;
    this.selectionWrite = this.selectionWrite.then(async () => {
      if (!this.selectionDirty) return;
      this.selectionDirty = false;
      // Selection is convenience state; losing it must never fail a command.
      await this.files.writeSelection(this.selection).catch((error: Error) => console.error("Selection could not be saved:", error.message));
    });
    await this.selectionWrite;
  }

  /** Runs `fn` on a draft, then journals and commits what it changed: all of it or none. */
  private mutate<T>(options: Mutation, fn: (draft: Draft) => T): Promise<T> {
    return this.enqueue(() => this.commit(options, fn));
  }
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work);
    this.tail = run
      .then(
        () => (this.journalEntries >= CHECKPOINT_ENTRIES || this.journalBytes >= CHECKPOINT_BYTES ? this.checkpointNow() : this.scheduleCheckpoint()),
        () => {},
      )
      .catch((error) => console.error("Catalog checkpoint failed:", (error as Error).message));
    return run;
  }
  /** Only from within the queue. */
  private async commit<T>(options: Mutation, fn: (draft: Draft) => T): Promise<T> {
    const draft = new Draft(this.photos, this.shoots, this.imports);
    const result = fn(draft);
    const up: Photo[] = [], removed: Photo[] = [];
    const lines: JournalEntry["up"] = [];
    const undo = new Map<string, Change>();
    for (const [id, next] of draft.changed) {
      const committed = this.photos.get(id);
      if (!next && !committed) continue;
      const change = options.undo && changeOf(committed, next);
      if (change) undo.set(id, change);
      if (!next) removed.push(committed!);
      else {
        const line = committed ? diffPhoto(committed, next) : next;
        if (!line) continue;
        up.push(next);
        lines.push(line);
      }
    }
    const shootsChanged = draft.shoots !== this.shoots;
    const listed = (notes: readonly ImportNote[]) => notes.map(({ id }) => id).join();
    const imports = draft.imports;
    if (!up.length && !removed.length && !shootsChanged && imports === this.imports) {
      options.afterCommit?.();
      return result;
    }
    const shoots = byCreation(draft.shoots);
    const entry = options.action
      ? { id: randomUUID(), time: new Date().toISOString(), source: options.source ?? "UI", action: options.action }
      : undefined;
    await this.appendJournal({
      e: this.epoch,
      ...(entry && { a: entry }),
      up: lines,
      rm: removed.map((photo) => photo.id),
      ...(shootsChanged && { shoots }),
      // The paths can be many, so they are written once.
      ...(imports !== this.imports && (listed(imports) !== listed(this.imports)
        ? { imports: [...imports] }
        : { read: imports.filter((note, i) => note !== this.imports[i]).map(({ id, shootId, done, total, cards, diskFull }) => ({ id, shootId, done, total, cards, diskFull })) })),
    });
    // Durable: commit to memory. Committed photos are frozen and replaced.
    const added = up.filter((photo) => !this.photos.has(photo.id));
    const gone = this.shoots.filter((shoot) => !shoots.some((s) => s.id === shoot.id));
    const came = shoots.filter((shoot) => !this.shoots.some((s) => s.id === shoot.id));
    const renamed = new Map(shoots.flatMap((shoot) => {
      const old = this.shoots.find((s) => s.id === shoot.id)?.name ?? shoot.name;
      return old === shoot.name ? [] : [[shoot.id, [old, shoot.name] as const]];
    }));
    for (const photo of removed) this.photos.delete(photo.id);
    for (const photo of up) this.photos.set(photo.id, Object.freeze(photo));
    this.shoots = shoots;
    this.imports = imports;
    if (added.length || came.length) this.photos = inOrder(this.photos.values(), shoots);
    this.changes.record(up.map((photo) => photo.id), removed.map((photo) => photo.id), added.length > 0 || removed.length > 0);
    if (entry) this.activity = [entry, ...this.activity].slice(0, 200);
    if (options.undo && (undo.size || gone.length || came.length || renamed.size)) this.undoStack.record({ ...options.undo, changes: undo, gone, came, renamed });
    if (removed.length) {
      const from = new Set(removed.map((photo) => photo.shootId));
      this.trash.record(removed, [...shoots, ...gone].filter((shoot) => from.has(shoot.id)));
      this.selection = this.selection.filter((id) => this.photos.has(id));
      this.selectionDirty = true;
    }
    const restored = added.length > 0 && this.trash.take(new Set(added.map((photo) => photo.id)));
    options.afterCommit?.();
    // Failing only costs "Recently removed" across a restart, never the edit.
    if (removed.length || restored)
      await this.trash.save().catch((error: Error) => console.error("Removed photos could not be saved:", error.message));
    if (this.selectionDirty) await this.flushSelection();
    this.emit("change", options.action ? undefined : ({ kind: "background" } satisfies ChangeEvent));
    return result;
  }
  /** Appends one durable line. A failed append forces a fresh snapshot before the next edit. */
  private async appendJournal(entry: JournalEntry) {
    if (this.journalDirty) {
      await this.checkpointNow();
      entry.e = this.epoch;
    }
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
      { photos: this.photos.values(), shoots: this.shoots, imports: this.imports, selection: this.selection, activity: this.activity },
      keepBackup,
    );
    this.journalEntries = 0;
    this.journalBytes = 0;
    this.journalDirty = false;
  }

  /** Changes several photos, or none when one of them moved on. */
  edit(requests: EditRequest[], options: EditOptions = {}) {
    const edits = editSchema.parse(requests);
    if (new Set(edits.map((e) => e.id)).size !== edits.length) throw new Error("INVALID_ARGUMENT: Duplicate photo IDs");
    const label = options.label ?? editLabel(edits.map((e) => e.patch));
    return this.mutate({ source: options.source, action: label, undo: { label, group: options.group } }, (draft) =>
      edits.map((e) => {
        const photo = draft.edit(e.id);
        if (photo.revision !== e.expectedRevision)
          throw new Error(`CONFLICT: ${photo.name} is at revision ${photo.revision}, not ${e.expectedRevision}. Read it again before editing.`);
        const patch = Object.fromEntries(Object.entries(e.patch).filter(([, value]) => value !== undefined)) as Partial<Recipe>;
        const recipe: Recipe = { ...photo.recipe, ...patch, crop: cropAfter(patch, photo.recipe, photo) };
        // The assistant may repeat what is already set.
        if (!same(recipe, photo.recipe)) {
          photo.recipe = recipe;
          photo.revision++;
        }
        if (options.autoLight) photo.autoLight = options.autoLight;
        return { id: photo.id, revision: photo.revision };
      }));
  }
  reset(photos: { id: string; expectedRevision: number }[], source = "UI") {
    const edits = photos.map(({ id, expectedRevision }) => {
      const photo = this.photo(id);
      return { id, expectedRevision, patch: asArrived(photo) };
    });
    return this.edit(edits, { source, label: plural("Reset", edits.length) });
  }

  /** Takes back the last change of this session, or does it again. With `only`, just if that step is still the last. */
  step(direction: "undo" | "redo", source = "UI", only?: string): Promise<{ ids: string[]; label: string } | null> {
    const back = direction === "undo";
    return this.enqueue(async () => {
      // Read when its turn comes, after changes still in the queue.
      const step = this.undoStack.top(direction);
      if (!step || (only !== undefined && step.id !== only)) return null;
      try {
        const action = `${back ? "Undo" : "Redo"}: ${step.label}`;
        // What goes now comes back as it is now, not as it was the first time.
        const notes: (() => void)[] = [];
        return await this.commit({ source, action, afterCommit: () => {
          for (const note of notes) note();
          this.undoStack.moved(direction);
        } }, (draft) => {
          const returning: Photo[] = [], ids: string[] = [];
          for (const [id, change] of step.changes) {
            if ("removed" in change === back && !("before" in change)) {
              returning.push("removed" in change ? change.removed : change.added);
              continue;
            }
            // Not brought back earlier, because it had been imported again.
            const now = draft.get(id);
            if (!now) continue;
            ids.push(id);
            if ("before" in change) {
              const { recipe, ...fields } = back ? change.before : change.after;
              const photo = Object.assign(draft.edit(id), fields);
              if (recipe) {
                photo.recipe = { ...photo.recipe, ...recipe };
                photo.revision++;
              }
            } else {
              notes.push(() => step.changes.set(id, "removed" in change ? { removed: now } : { added: now }));
              draft.remove(id);
            }
          }
          const [coming, going] = back ? [step.gone, step.came] : [step.came, step.gone];
          if (returning.length) ids.push(...this.putBack(draft, returning, coming));
          else if (step.changes.size && !ids.length) throw new Error("NOT_FOUND: These photos are no longer in the library");
          const absent = coming.filter((shoot) => !draft.shoots.some((s) => s.id === shoot.id));
          if (absent.length) draft.shoots = [...draft.shoots, ...absent];
          for (const [i, { id }] of going.entries()) {
            const now = draft.shoots.find((shoot) => shoot.id === id);
            if (now) notes.push(() => (going[i] = now));
          }
          this.dropEmpty(draft, going);
          if (back) draft.imports = without(draft.imports, (note) => note.id === step.group);
          if (step.renamed.size) draft.shoots = draft.shoots.map((shoot) => {
            const names = step.renamed.get(shoot.id);
            return names ? { ...shoot, name: names[back ? 0 : 1] } : shoot;
          });
          return { ids, label: step.label };
        });
      } catch (error) {
        // A step that cannot be taken must not block the ones below it.
        this.undoStack.drop(direction);
        throw error;
      }
    });
  }
  /** A shoot that has gained photos since stays with them. */
  private dropEmpty(draft: Draft, shoots: readonly Shoot[]) {
    if (!shoots.length) return;
    const used = new Set([...draft.photos()].map((photo) => photo.shootId));
    const going = new Set(shoots.map((shoot) => shoot.id).filter((id) => !used.has(id)));
    if (going.size) draft.shoots = draft.shoots.filter((shoot) => !going.has(shoot.id));
  }
  /** Leaves out photos that are here already, under this or another id. Throws when that is all of them. Returns the ids of the others. */
  private putBack(draft: Draft, photos: Photo[], shoots: readonly Shoot[]): string[] {
    const here = new Originals(this.photos.values());
    const coming = photos.filter((photo) => !draft.get(photo.id) && !here.at(photo.path).some((other) => sameInPlace(other, photo)));
    if (!coming.length) throw new Error("ALREADY_IMPORTED: These photos are in the library");
    for (const photo of coming) {
      draft.add(photo);
      const shoot = shoots.find((s) => s.id === photo.shootId);
      if (shoot && !draft.shoots.some((s) => s.id === shoot.id)) draft.shoots = [...draft.shoots, shoot];
    }
    const { moved, added } = adoptShoots([...this.photos.values(), ...coming], draft.shoots);
    for (const photo of moved) draft.add(photo);
    if (added.length) draft.shoots = [...draft.shoots, ...added];
    return coming.map((photo) => photo.id);
  }

  async metadata(ids: string[], patch: MetadataPatch, options: Omit<EditOptions, "autoLight"> = {}) {
    const requested = idsSchema.parse(ids);
    const valid = metadataPatchSchema.parse(patch);
    const label = options.label ?? metadataLabel(valid, requested.length);
    return this.mutate({ source: options.source, action: label, undo: { label, group: options.group } }, (draft) => {
      for (const id of requested) Object.assign(draft.edit(id), valid);
      return requested;
    });
  }
  /** What the app found out by itself: no activity, no undo. `find` sees each photo as it is when its turn comes. */
  async learn(ids: Iterable<string>, find: (photo: Photo) => Partial<Photo> | null) {
    return this.mutate({}, (draft) => {
      const changed: string[] = [];
      for (const id of ids) {
        const photo = draft.get(id), news = photo && find(photo);
        if (!news) continue;
        Object.assign(draft.edit(id), news);
        changed.push(id);
      }
      return changed;
    });
  }
  /**
   * Photos of an import: one undo step for all of it. One that came back in the meantime, by Undo or from the removed
   * ones, is not added again. `copied` from a card: such a one has to hold the same picture. Returns the ids they have
   * in the library.
   */
  async add(photos: Photo[], shoot: Shoot, options: { source?: string; action?: string; import?: { id: string; done: number }; copied?: boolean } = {}): Promise<string[]> {
    const { import: from, copied, ...rest } = options;
    return this.enqueue(async () => {
      const coming = new Originals(photos), here = new Map<string, string>();
      for (const photo of this.photos.values()) {
        const twin = coming.at(photo.path).find((one) => sameInPlace(one, photo)) ?? (!photo.missing && coming.mayHave(photo.name) ? coming.match(photo) : null);
        // Another camera's picture may have the same name, size and time.
        if (twin && copied && twin.path !== photo.path && !(await sameFile(twin.path, photo.path).catch(() => false))) continue;
        if (twin) here.set(twin.id, photo.id);
      }
      const fresh = photos.filter((photo) => !here.has(photo.id));
      await this.commit({ ...rest, ...(from && { undo: { label: "Import", group: from.id } }) }, (draft) => {
        if (from) draft.imports = draft.imports.map((note) => (note.id === from.id ? { ...note, ...(fresh.length && { shootId: shoot.id }), done: from.done } : note));
        if (fresh.length && !draft.shoots.some((s) => s.id === shoot.id)) draft.shoots = [...draft.shoots, shoot];
        for (const photo of fresh) draft.add(photo);
      });
      return photos.map((photo) => here.get(photo.id) ?? photo.id);
    });
  }

  unfinishedImports(): readonly ImportNote[] {
    return this.imports;
  }
  removedSince(time: string): Photo[] {
    return this.trash.since(time);
  }
  /** Notes an import, in place of the ones it covers. */
  async noteImport(note: ImportNote, covered: readonly string[] = []) {
    await this.mutate({}, (draft) => {
      draft.imports = [...draft.imports.filter(({ id }) => id !== note.id && !covered.includes(id)), note];
    });
  }
  async importIsAt(id: string, news: Partial<Pick<ImportNote, "done" | "total" | "cards" | "diskFull">>) {
    await this.mutate({}, (draft) => {
      if (draft.imports.some((note) => note.id === id)) draft.imports = draft.imports.map((note) => (note.id === id ? { ...note, ...news } : note));
    });
  }
  async forgetImport(id: string) {
    await this.mutate({}, (draft) => {
      draft.imports = without(draft.imports, (note) => note.id === id);
    });
  }
  /** The step Undo would take back. The group of an import's is its id. */
  get nextUndo(): { id: string; group?: string } | undefined {
    return this.undoStack.top("undo");
  }

  async renameShoot(id: string, name: string, source = "UI") {
    const valid = shootNameSchema.parse(name);
    return this.changeShoot(id, { name: valid }, { source, action: "Rename shoot", undo: { label: "Rename shoot" } });
  }
  async setShootAuto(id: string, auto: unknown, source = "UI") {
    return this.changeShoot(id, { auto: autoSettingsSchema.parse(auto) }, { source, action: "Change Auto settings" });
  }
  private changeShoot(id: string, change: Partial<Shoot>, options: Mutation) {
    return this.mutate(options, (draft) => {
      draft.shoot(id);
      draft.shoots = draft.shoots.map((shoot) => (shoot.id === id ? { ...shoot, ...change } : shoot));
    });
  }

  /**
   * Selection is session state, not an edit: it updates memory immediately,
   * adds no activity row, never rewrites the catalog, and is persisted lazily
   * (debounced) to its own small file.
   */
  async select(ids: string[], source = "UI") {
    z.array(idSchema).max(MAX_PHOTO_BATCH_SIZE).parse(ids);
    if (ids.some((id) => !this.photos.has(id))) throw new Error("NOT_FOUND: Selection contains missing photo");
    this.selection = [...new Set(ids)];
    this.scheduleSelectionSave();
    this.emit("change", { kind: "selection", source } satisfies ChangeEvent);
  }

  async removePhotos(ids: string[], source = "UI") {
    const requested = idsSchema.parse(ids);
    const label = plural("Remove", requested.length);
    return this.mutate({ source, action: label, undo: { label } }, (draft) => {
      for (const id of requested) {
        draft.need(id);
        draft.remove(id);
      }
      return requested;
    });
  }
  async removeShoot(id: string, source = "UI") {
    const label = `Remove ${this.shoot(id).name}`;
    return this.mutate({ source, action: label, undo: { label } }, (draft) => {
      draft.shoot(id);
      const ids = this.allPhotos().filter((photo) => photo.shootId === id).map((photo) => photo.id);
      for (const photo of ids) draft.remove(photo);
      draft.shoots = draft.shoots.filter((shoot) => shoot.id !== id);
      draft.imports = without(draft.imports, (note) => note.shootId === id);
      return ids;
    });
  }
  /** Removals of the last 30 days, across restarts, newest first. */
  removedBatches(): RemovedBatch[] {
    return this.trash.list();
  }
  async restore(ids: string[], source = "UI") {
    const requested = idsSchema.parse(ids);
    const label = plural("Restore", requested.length);
    return this.mutate({ source, action: label, undo: { label } }, (draft) => {
      const found = this.trash.find(new Set(requested));
      const photos = requested.flatMap((id) => {
        const photo = found.get(id);
        if (!photo && !draft.get(id)) throw new Error(`NOT_FOUND: Photo ${id} can no longer be restored`);
        return photo ?? [];
      });
      const shoots = [...new Set(photos.map((photo) => photo.shootId))].flatMap((id) => this.trash.shoot(id) ?? []);
      return this.putBack(draft, photos, shoots);
    });
  }
}
