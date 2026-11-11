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
type Catalog = {
  version: 1;
  photos: Photo[];
  selection: string[];
  activity: AppState["activity"];
};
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

export class PhotoService extends EventEmitter {
  private recoveredFrom: string | undefined;
  private selection: string[] = [];
  private selectionTimer: ReturnType<typeof setTimeout> | undefined;
  private selectionDirty = false;
  private selectionWrite: Promise<void> = Promise.resolve();
  private data: Catalog = {
    version: 1,
    photos: [],
    selection: [],
    activity: [],
  };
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
  static async open(catalogPath: string) {
    const s = new PhotoService(catalogPath);
    await mkdir(path.dirname(catalogPath), { recursive: true });
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(catalogPath, "utf8"));
      await s.load(raw);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return s;
      return s.recover(e as Error);
    }
    return s;
  }
  /**
   * The catalog could not be read. Restores the last backup when it is valid
   * (the damaged file is set aside, never deleted); otherwise throws
   * `CatalogDamagedError`, which the host resolves with `startFresh`.
   */
  private async recover(cause: Error): Promise<PhotoService> {
    try {
      await this.load(JSON.parse(await readFile(this.backupPath, "utf8")));
    } catch {
      throw new CatalogDamagedError(
        `Cannot load catalog: ${cause.message}`,
        this.catalogPath,
      );
    }
    const damagedPath = `${this.catalogPath}.damaged-${stamp()}`;
    await rename(this.catalogPath, damagedPath);
    await writeFile(
      this.catalogPath,
      JSON.stringify({ ...this.data, selection: this.selection }),
      { mode: 0o600 },
    );
    this.recoveredFrom = damagedPath;
    return this;
  }
  /** Sets the damaged catalog and its backup aside, then opens an empty catalog. */
  static async startFresh(catalogPath: string) {
    const suffix = `.damaged-${stamp()}`;
    for (const file of [catalogPath, `${catalogPath}.bak`]) {
      await rename(file, `${file}${suffix}`).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
    return PhotoService.open(catalogPath);
  }
  /** Where the damaged catalog was set aside when this session restored a backup. */
  get restoredFrom(): string | undefined {
    return this.recoveredFrom;
  }
  private get backupPath() {
    return `${this.catalogPath}.bak`;
  }
  private async load(parsed: unknown) {
    if (typeof parsed !== "object" || parsed === null) throw new Error("Unsupported catalog version");
    const raw = parsed as Record<string, unknown>;
    if (raw.version !== 1) throw new Error("Unsupported catalog version");
    const photos = z.array(photoSchema).parse(raw.photos);
    const photoIds = new Set<string>();
    for (const photo of photos) {
      if (photoIds.has(photo.id))
        throw new Error(`Duplicate photo ID: ${photo.id}`);
      photoIds.add(photo.id);
    }
    const selection = z.array(idSchema).parse(raw.selection ?? []);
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
    this.selection = [...new Set(saved ?? selection)].filter((id) =>
      photoIds.has(id),
    );
    this.data = {
      version: 1,
      photos,
      selection: this.selection,
      activity: z.array(activitySchema).max(200).parse(raw.activity ?? []),
    };
    await Promise.all(
      this.data.photos.map(async (p) => {
        p.missing = !(await access(p.path).then(
          () => true,
          () => false,
        ));
      }),
    );
  }
  async idle() {
    await this.tail;
    await this.flushSelection();
  }
  state(): AppState {
    return structuredClone({
      ...this.data,
      selection: this.selection,
      jobs: this.jobs,
    });
  }
  /**
   * Re-checks whether originals still exist (all photos, or the given ids).
   * In-memory only: `missing` is derived from the disk, never an edit, so it
   * writes nothing and adds no activity. Emits one change if any flag moved.
   */
  async refreshMissing(ids?: string[]): Promise<string[]> {
    const wanted = ids ? new Set(ids) : undefined;
    const targets = this.data.photos.filter((p) => !wanted || wanted.has(p.id));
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
      const live = this.data.photos.find((p) => p.id === result.id);
      // A relink that landed during the check wins over a stale answer.
      if (!live || live.path !== result.path) continue;
      if (Boolean(live.missing) !== result.missing) {
        live.missing = result.missing;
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
        console.error("Selection could not be saved:", (error as Error).message);
      } finally {
        await unlink(temp).catch(() => {});
      }
    });
    await this.selectionWrite;
  }
  photo(id: string): Photo {
    const p = this.data.photos.find((p) => p.id === id);
    if (!p) throw new Error(`NOT_FOUND: Photo ${id}`);
    return structuredClone(p);
  }
  photoIds(): string[] {
    return this.data.photos.map((photo) => photo.id);
  }
  private mutate<T>(
    action: string,
    source: string,
    fn: (next: Catalog) => T | Promise<T>,
  ): Promise<T> {
    const run = this.tail.then(async () => {
      const next = structuredClone(this.data);
      const result = await fn(next);
      // Selection moves outside the mutation queue; carry the latest value
      // through and drop ids this mutation removed.
      const remaining = new Set(next.photos.map((photo) => photo.id));
      next.selection = this.selection.filter((id) => remaining.has(id));
      next.activity.unshift({
        id: randomUUID(),
        time: new Date().toISOString(),
        source,
        action,
      });
      next.activity = next.activity.slice(0, 200);
      const temp = `${this.catalogPath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
        // The catalog being replaced loaded or saved cleanly, so it is a good
        // restore point. A backup failure must not fail the edit.
        await copyFile(this.catalogPath, this.backupPath).catch(() => {});
        await rename(temp, this.catalogPath);
      } finally {
        await unlink(temp).catch(() => {});
      }
      this.data = next;
      this.selection = next.selection;
      this.emit("change");
      return result;
    });
    this.tail = run.catch(() => {});
    return run;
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
    for (const file of candidates) {
      if (this.data.photos.some((p) => p.path === file)) continue;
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
    }
    return this.mutate("Import photos", source, (next) => {
      const imported = inspected.filter(
        (p) => !next.photos.some((old) => old.path === p.path),
      );
      next.photos.push(...imported);
      return { imported: imported.map((p) => p.id), errors };
    });
  }
  async edit(requests: EditRequest[], source = "UI") {
    const edits = editSchema.parse(requests);
    if (new Set(edits.map((e) => e.id)).size !== edits.length)
      throw new Error("INVALID_ARGUMENT: Duplicate photo IDs");
    return this.mutate(`Edit ${edits.length} photo(s)`, source, (next) => {
      const photosById = new Map(next.photos.map((photo) => [photo.id, photo]));
      const targets = edits.map((e) => {
        const p = photosById.get(e.id);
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
      return targets.map(({ p, recipe }) => {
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
    return this.mutate(direction, source, (next) => {
      const p = next.photos.find((p) => p.id === id);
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
    return this.mutate("Update photo metadata", source, (next) => {
      const photosById = new Map(next.photos.map((photo) => [photo.id, photo]));
      const missing = requested.find((photoId) => !photosById.has(photoId));
      if (missing) throw new Error(`NOT_FOUND: Photo ${missing}`);
      for (const photoId of requested)
        Object.assign(photosById.get(photoId)!, valid);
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
    const availableIds = new Set(this.data.photos.map((photo) => photo.id));
    if (ids.some((id) => !availableIds.has(id)))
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
      (next) => {
        const available = new Set(next.photos.map((photo) => photo.id));
        const missing = requested.filter((id) => !available.has(id));
        if (missing.length) {
          throw new Error(`NOT_FOUND: Photo ${missing[0]}`);
        }
        const removed = new Set(requested);
        next.photos = next.photos.filter((photo) => !removed.has(photo.id));
        next.selection = next.selection.filter((id) => !removed.has(id));
        return requested;
      },
    );
  }
  photosByIds(ids: string[]): Photo[] {
    const requested = z
      .array(idSchema)
      .min(1)
      .max(MAX_PHOTO_BATCH_SIZE)
      .parse(ids);
    const photosById = new Map(
      this.data.photos.map((photo) => [photo.id, photo]),
    );
    return requested.map((id) => {
      const photo = photosById.get(id);
      if (!photo) throw new Error(`NOT_FOUND: Photo ${id}`);
      return structuredClone(photo);
    });
  }
  async relink(id: string, newPath: string) {
    const canonical = await realpath(newPath);
    const info = await inspectImage(canonical);
    const fileStat = await stat(canonical);
    return this.mutate("Relink original", "UI", (next) => {
      const p = next.photos.find((p) => p.id === id);
      if (!p) throw new Error("NOT_FOUND: Photo");
      if (next.photos.some((q) => q.id !== id && q.path === canonical))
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
