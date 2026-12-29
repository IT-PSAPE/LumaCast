import { homedir } from "node:os";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  autoSettingsSchema,
  cropShapeSchema,
  metadataPatchSchema,
  MAX_PHOTO_BATCH_SIZE,
  patchSchema,
  recipeSchema,
  type EditRequest,
  type Photo,
  type Recipe,
} from "@lumacast/photo-model";
import { lensProfileById, listLenses, matchLensProfile, type PhotoEngine } from "@lumacast/photo-imaging";
import { AutoRunner } from "./auto.js";
import { onCard } from "./card.js";
import { CopyFolder } from "./copy-folder.js";
import { ExportManager, exportSchema } from "./export.js";
import { Importer } from "./import.js";
import { collectImportCandidates } from "./import-scan.js";
import { Measurer } from "./measurer.js";
import { OriginalsWatch } from "./originals.js";
import { PhotoService } from "./service.js";
import { Suggestions } from "./suggest.js";

const QUIT_WAIT_MS = 3000;
const id = z.string().min(1).max(100);
const ids = z.array(id).min(1).max(MAX_PHOTO_BATCH_SIZE);
const paths = z.array(z.string().min(1)).min(1).max(MAX_PHOTO_BATCH_SIZE);
const revisions = z.array(z.object({ id, expectedRevision: z.number().int().nonnegative() }).strict()).min(1).max(MAX_PHOTO_BATCH_SIZE);
const byId = z.object({ id }).strict();
const byIds = z.object({ ids }).strict();
const unsaved = z.object({ id, recipe: recipeSchema.optional() });
const nothing = z.unknown();
const place = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);

export type CommandOptions = {
  /** Runs before a photo is measured in the background; the app makes its thumbnail. */
  beforeMeasure?: (photo: Photo) => Promise<unknown>;
  /** Where photos of memory cards are copied to: the file that remembers a person's choice, and the folder until then. */
  copies?: { settingsFile: string; folder: string };
  /** How often drives are looked at; for tests. */
  lookAgainMs?: number;
};
type Handler = (args: never, source: string) => unknown;
const command = <Schema extends z.ZodType>(schema: Schema, run: (args: z.output<Schema>, source: string) => unknown) => ({ schema, run: run as Handler });

/** Everything the window and the assistant can ask for. Arguments are checked here, whoever sends them. */
export class Commands {
  readonly exports: ExportManager;
  readonly importer: Importer;
  readonly measurer: Measurer;
  readonly copyFolder: CopyFolder;
  readonly suggest: Suggestions;
  readonly auto: AutoRunner;
  readonly originals: OriginalsWatch;
  private readonly table: Record<string, { schema: z.ZodType; run: Handler }>;

  constructor(readonly service: PhotoService, readonly engine: PhotoEngine, options: CommandOptions = {}) {
    this.originals = new OriginalsWatch(service, engine, options.lookAgainMs);
    this.exports = new ExportManager(service, engine, (photo) => this.originals.holds(photo));
    this.measurer = new Measurer(service, engine, options.beforeMeasure, () => this.exports.idle());
    this.copyFolder = new CopyFolder(options.copies?.settingsFile ?? null, options.copies?.folder ?? path.join(homedir(), "Pictures", "LumaFlux"));
    this.importer = new Importer(service, engine, this.copyFolder, () => this.measurer.start());
    this.suggest = new Suggestions(engine, this.measurer);
    this.auto = new AutoRunner(service, this.measurer, this.suggest);
    this.table = this.commands();
  }

  async run(name: string, args: unknown = {}, source = "UI"): Promise<unknown> {
    const entry = Object.hasOwn(this.table, name) ? this.table[name] : undefined;
    if (!entry) throw new Error(`UNKNOWN_COMMAND: ${name}`);
    return entry.run(entry.schema.parse(args ?? {}) as never, source);
  }

  private commands() {
    const { service, suggest } = this;
    const withRecipe = (a: { id: string; recipe?: Recipe | undefined }) => {
      const photo = service.photo(a.id);
      return [photo, a.recipe ?? photo.recipe] as const;
    };
    return {
      get_app_delta: command(z.object({ since: z.number().int().optional() }).strict(), (a) => service.delta(a.since)),
      set_selection: command(z.object({ ids: z.array(id).max(MAX_PHOTO_BATCH_SIZE) }).strict(), (a, source) => service.select(a.ids, source)),

      import_photos: command(
        z.object({ paths, shootId: id.optional(), name: z.string().max(120).optional() }).strict(),
        (a, source) => this.importer.run(a as Parameters<Importer["run"]>[0], source),
      ),
      look_at_import: command(z.object({ paths }).strict(), async (a) => {
        const cards = await onCard((await Promise.all(a.paths.map((file) => realpath(file).catch(() => [])))).flat());
        const photos = cards.length ? (await collectImportCandidates(cards)).candidates.length : 0;
        return { card: cards.length > 0, photos, copyFolder: this.copyFolder.get() };
      }),
      get_copy_folder: command(nothing, () => this.copyFolder.get()),
      set_copy_folder: command(z.object({ directory: z.string().min(1) }).strict(), (a) => this.copyFolder.set(a.directory)),
      import_progress: command(nothing, () => this.importer.progress()),
      cancel_import: command(nothing, () => this.importer.cancel()),
      continue_import: command(byId, (a, source) => this.importer.continue(a.id, source)),
      forget_import: command(byId, (a) => service.forgetImport(a.id)),
      rename_shoot: command(z.object({ id, name: z.string() }).strict(), (a, source) => service.renameShoot(a.id, a.name, source)),
      set_shoot_auto: command(z.object({ id, auto: autoSettingsSchema }).strict(), (a, source) => service.setShootAuto(a.id, a.auto, source)),
      remove_shoot: command(byId, (a, source) => this.importer.stopInto(a.id, () => service.removeShoot(a.id, source))),
      remove_photos_from_library: command(byIds, (a, source) => service.removePhotos(a.ids, source)),
      restore_photos_to_library: command(byIds, async (a, source) => this.returned(await service.restore(a.ids, source))),
      list_removed_photos: command(nothing, () => service.removedBatches()),
      update_photos_metadata: command(z.object({ ids }).extend(metadataPatchSchema.shape).strict(), ({ ids, ...patch }, source) => service.metadata(ids, patch, { source })),

      apply_batch_edits: command(
        z.object({
          edits: z.array(z.object({ id, expectedRevision: z.number().int().nonnegative(), patch: patchSchema }).strict()).min(1).max(MAX_PHOTO_BATCH_SIZE),
          editSessionId: z.string().min(1).max(100).optional(),
        }).strict(),
        async (a, source) => service.edit(await this.withHealSources(a.edits as EditRequest[]), { source, group: a.editSessionId }),
      ),
      reset_edits: command(z.object({ photos: revisions }).strict(), (a, source) => service.reset(a.photos, source)),
      undo: command(z.object({ step: id.optional() }).strict(), (a, source) => this.step("undo", source, a.step)),
      redo: command(nothing, (_a, source) => this.step("redo", source)),

      suggest_light: command(unsaved.strict(), (a) => suggest.light(...withRecipe(a))),
      suggest_white_balance: command(unsaved.extend({ at: place.optional() }).strict(), (a) => suggest.whiteBalance(...withRecipe(a), a.at)),
      suggest_straighten: command(unsaved.strict(), (a) => suggest.straighten(...withRecipe(a))),
      suggest_crop: command(unsaved.extend({ shape: cropShapeSchema }).strict(), (a) => suggest.crop(...withRecipe(a), a.shape)),
      get_lens_match: command(byId, (a) => {
        const { profile, message } = matchLensProfile(service.photo(a.id).metadata ?? {});
        return { profile, message };
      }),
      list_lenses: command(z.object({ id, query: z.string().max(200).optional() }).strict(), (a) => listLenses(service.photo(a.id).metadata ?? {}, a.query)),
      get_lens_profile: command(z.object({ id, lensId: z.string().min(1).max(200) }).strict(), (a) => {
        const { profile, message } = lensProfileById(service.photo(a.id).metadata ?? {}, a.lensId);
        return { profile, message };
      }),

      start_auto: command(z.object({ ids, settings: autoSettingsSchema, redo: z.boolean().optional() }).strict(), (a, source) => this.auto.start(a.ids, a.settings, a.redo, source)),
      cancel_auto: command(nothing, () => this.auto.cancel()),

      export_photos: command(exportSchema, (a) => this.exports.start(a)),
      retry_export: command(byId, (a) => this.exports.retry(a.id)),
      cancel_export_job: command(byId, (a) => this.exports.cancel(a.id)),
    };
  }

  private async step(direction: "undo" | "redo", source: string, only?: string) {
    // Taking back a run that is still going would leave its rest behind.
    if (this.service.auto?.status === "running" && (!only || only === this.service.state().history.step)) {
      this.auto.cancel();
      await this.auto.idle();
    }
    let step: Awaited<ReturnType<PhotoService["step"]>>;
    const next = direction === "undo" ? this.service.nextUndo : undefined;
    if (next?.group && this.service.importing.has(next.group) && (!only || only === next.id)) {
      // That very step: another change may be the last one by then.
      step = await this.importer.stop(next.group, () => this.service.step(direction, source, next.id));
    } else step = await this.service.step(direction, source, only);
    if (step) await this.returned(step.ids);
    return step;
  }
  /** An original may have moved while its photo was out of the library. */
  private async returned(ids: string[]) {
    await this.originals.check(ids).catch(() => {});
    return ids;
  }
  /** Saves where each repair comes from, so it is the same at every size. */
  private async withHealSources(edits: EditRequest[]): Promise<EditRequest[]> {
    return Promise.all(edits.map(async (edit) => {
      if (!edit.patch.spots?.some((spot) => !spot.source)) return edit;
      const { path, recipe } = this.service.photo(edit.id);
      const spots = await Promise.all(edit.patch.spots.map(async (spot) =>
        spot.source ? spot : { ...spot, source: await this.engine.healSource(path, { ...recipe, ...edit.patch }, spot).then(([x, y]): [number, number] => [x, y], () => null) }));
      return { ...edit, patch: { ...edit.patch, spots } };
    }));
  }

  async close() {
    this.auto.cancel();
    this.exports.cancelAll();
    this.originals.close();
    // A drive that does not answer must not keep the app open; the import is noted and goes on next time.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.importer.close(), new Promise((resolve) => (timer = setTimeout(resolve, QUIT_WAIT_MS)))]);
    clearTimeout(timer);
    await Promise.all([this.auto.idle(), this.exports.idle(), this.measurer.close()]);
    await this.service.close();
  }
}
