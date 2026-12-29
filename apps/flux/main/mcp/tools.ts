// What an assistant can do: the same commands the window uses, in a few tools
// made for looking at many photos and correcting itself. The chat in the window
// and outside apps get the same ones. Who may call what is in ./service.ts and
// ../assistant/chat-tools.ts.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
import {
  asArrived, autoSettingsSchema, cropAfter, cropShapeSchema, defaultAutoSettings, exportNamingSchema, looks, outputSize,
  type AutoJob, type ExportJob, type Photo, type Recipe, type Shoot,
} from '@lumacast/photo-model';
import type { ProviderPicture } from '@lumacast/agent-host';
import { onCard, type Commands } from '@lumacast/photo-library';
import { matchesFlag as matches, type AssistantTool } from '../../shared/assistant-tools';
import { ShortIds } from '../../shared/short-ids';
import type { Thumbnails } from '../thumbnails';
import { compactCrop, compactEdit, compactPhoto, compactStats, facesInPicture } from './compact';
import { agentEditSchema, toPatch } from './edit-schema';
import guide from '../../skills/professional-photo-editing/SKILL.md?raw';
import { contactSheet, fileFacts, shownFile, sideBySide } from './pictures';
import { assertAllowed } from './roots';

type ToolContext = { commands: Commands; thumbnails: Pick<Thumbnails, 'get'>; /** For tests. */ waitMs?: number };

type ImportResult = Awaited<ReturnType<Commands['importer']['run']>>;

const looksAt: ReadonlySet<AssistantTool> = new Set(['contact_sheet', 'check_photo', 'check_export']);
const SHEET = 48;
const FACES = 12;
/** Clients give up on a call after a minute. */
const WAIT_MS = 45_000;
/** How long stopped work gets to finish the photos it is at. */
const STOP_MS = 5000;
const ME = 'Assistant';

/** `copyTo`: the folder that photos of a memory card would be copied to. */
type AskedToo = { copyTo?: string };
interface ToolAnswer { value: unknown; pictures?: ProviderPicture[] }
export interface FluxTool {
  name: AssistantTool;
  /** Its pictures show the assistant what it did. */
  looks?: true;
  description: string;
  schema: z.ZodObject;
  /** Throws what would make the call fail anyway, before a person is asked to allow it. What it gives back belongs in the question. */
  check?(args: never): Promise<AskedToo>;
  /**
   * Takes what `schema` made of the arguments. An aborted `signal` ends the
   * waiting, and the work this call started with it: then this throws the
   * signal's reason, unless the work was done first. `reply` stops what this
   * call started and left running. Work started elsewhere is never stopped.
   */
  run(args: never, signal: AbortSignal, reply?: AbortSignal): Promise<ToolAnswer>;
}

const photosArg = z.array(z.string()).min(1).max(1000).describe('Photo ids');
const flagFilter = z.enum(['pick', 'reject', 'none', 'not-rejected']);
const counts = (photos: Photo[]) => ({
  photos: photos.length,
  picks: photos.filter((photo) => photo.flag === 'pick').length,
  rejects: photos.filter((photo) => photo.flag === 'reject').length,
  edited: photos.filter((photo) => compactEdit(photo)).length,
  missing: photos.filter((photo) => photo.missing).length || undefined,
});
const image = (jpeg: Uint8Array): ProviderPicture => ({ mimeType: 'image/jpeg', data: Buffer.from(jpeg).toString('base64') });
const answer = (value: unknown): ToolAnswer => ({ value });
const going = (status: ExportJob['status'] | undefined) => status === 'queued' || status === 'running';
const autoResult = ({ id: _id, ...job }: AutoJob) => job;

/** What is wrong, in words the assistant can act on. */
export const problem = (error: unknown): string =>
  error instanceof z.ZodError ? error.issues.map(({ path, message }) => `${path.join('.')}: ${message}`).join('; ') : (error as Error).message;

/** `roots`: the folders opened to assistants, as they are at each call. */
export function createTools({ commands, thumbnails, waitMs = WAIT_MS }: ToolContext, roots: () => readonly string[]): FluxTool[] {
  const tools: FluxTool[] = [];
  const until = async (done: () => boolean, signal?: AbortSignal, ms = waitMs) => {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end) {
      signal?.throwIfAborted();
      await pause(100, undefined, signal && { signal }).catch(() => {});
    }
  };
  /** Waits for work this call started. A stop ends that work: during the call by `signal`, afterwards by `reply`. */
  const finish = async (work: { done: () => boolean; stopped: () => boolean; stop: () => unknown }, signal: AbortSignal, reply?: AbortSignal) => {
    const stop = () => { if (!work.done()) work.stop(); };
    reply?.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      await until(work.done, signal);
    } catch {
      stop();
      await until(work.done, undefined, STOP_MS);
    }
    if (signal.aborted && (!work.done() || work.stopped())) throw signal.reason;
  };
  const { service, engine } = commands;
  const run = (name: string, args?: unknown) => commands.run(name, args, ME);

  function tool<Shape extends z.ZodRawShape>(name: AssistantTool, description: string, shape: Shape, run: (args: z.output<z.ZodObject<Shape>>, signal: AbortSignal, reply?: AbortSignal) => Promise<ToolAnswer>, check?: (args: z.output<z.ZodObject<Shape>>) => Promise<AskedToo>) {
    tools.push({ name, ...(looksAt.has(name) && { looks: true }), description, schema: z.object(shape), run: run as FluxTool['run'], ...(check && { check: check as FluxTool['check'] }) });
  }

  const photoIds = () => new ShortIds(service.allPhotos().map(({ id }) => id), 'photo');
  const shootIds = () => new ShortIds(service.state().shoots.map(({ id }) => id), 'shoot');
  const inShoot = (shoot: Shoot, filter?: z.infer<typeof flagFilter>) => service.allPhotos().filter((photo) => photo.shootId === shoot.id && matches(photo, filter));
  const theShoot = (id: string) => service.shoot(shootIds().find(id));
  const thePhotos = (ids: string[]) => {
    const known = photoIds();
    return ids.map((id) => service.photo(known.find(id)));
  };
  const chosen = (a: { shoot?: string | undefined; photos?: string[] | undefined; flag?: z.infer<typeof flagFilter> | undefined }) => {
    if (a.photos) return thePhotos(a.photos).filter((photo) => matches(photo, a.flag));
    if (a.shoot) return inShoot(theShoot(a.shoot), a.flag);
    throw new Error('Give a shoot or photos');
  };
  const lensProfile = async (id: string, lensId: string) => {
    const { profile, message } = (await run('get_lens_profile', { id, lensId })) as { profile: Recipe['lensProfile']; message: string };
    if (!profile) throw new Error(message);
    return profile;
  };

  tool('get_editing_guide', 'How to choose, crop and develop event photos here, with the numbers to aim for. Read it before the first edit.', {}, async () => answer(guide));

  tool('list_shoots', 'All shoots with counts, and the photos the person has selected in the window.', {}, async () => {
    const { shoots, selection } = service.state(), ids = shootIds(), photos = photoIds();
    return answer({
      shoots: shoots.map((shoot) => ({ id: ids.short(shoot.id), name: shoot.name, ...counts(inShoot(shoot)) })),
      selected: selection.slice(0, 200).map((id) => photos.short(id)),
    });
  });

  tool('get_shoot',
    'A shoot: its Auto settings, and its photos in the order taken. Measured from the original: sharp and faceSharp 0-100, bright 0-1, black/white % lost, tilt in degrees to turn clockwise. edit lists what is set.',
    { shoot: z.string(), flag: flagFilter.optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(300).default(150) },
    async (a) => {
      await commands.measurer.save();
      const shoot = theShoot(a.shoot), all = inShoot(shoot), photos = all.filter((photo) => matches(photo, a.flag)), ids = photoIds();
      return answer({
        name: shoot.name, settings: shoot.auto, ...counts(all), found: photos.length,
        list: photos.slice(a.offset, a.offset + a.limit).map((photo) => compactPhoto(photo, ids.short(photo.id))),
      });
    });

  let importing: { work: Promise<ImportResult>; result?: ImportResult; done: boolean } | undefined;
  tool('import', 'Bring in files or folders. Without shoot, new photos make a new one, unless that folder was imported before or they clearly belong to a shoot that is here: joined then names it. Photos on a memory card are copied to the person\'s folder for copies, in a folder named after the shoot, and copiedTo says where; folders on a disk stay where they are. The card can be emptied only when the result has both notCopied and otherFiles and both are 0. If one is missing or above 0, never say so: say that some files may still be only on the card. COPY_FOLDER or COPY_FOLDER_ON_CARD: the person has to choose another folder for copies in LumaFlux. An import is unfinished when its source goes away, or with diskFull when the person has to make room for the copies: then import the same paths again to go on. Photos already here are not added twice; returned counts missing ones whose original was found. Only folders the person opened to assistants work. Waits up to 45 s; if still running, use get_import.',
    { paths: z.array(z.string()).min(1).max(500), shoot: z.string().optional(), name: z.string().max(120).optional().describe('Asks for a new shoot with this name; a new shoot has the folder\'s name by default') },
    async (a, signal, reply) => {
      const paths = await Promise.all(a.paths.map((file) => assertAllowed(file, roots())));
      const stop = new AbortController();
      const work = commands.importer.run({ paths, ...(a.name !== undefined && { name: a.name }), ...(a.shoot && { shootId: theShoot(a.shoot).id }) }, ME, stop.signal);
      const mine: NonNullable<typeof importing> = { work, done: false };
      importing = mine;
      void work.then((result) => { mine.result = result; }, () => {}).finally(() => { mine.done = true; });
      await finish({ done: () => mine.done, stopped: () => mine.result?.cancelled === true, stop: () => stop.abort() }, signal, reply);
      return importResult(mine);
    }, async (a) => {
      const paths = await Promise.all(a.paths.map((file) => assertAllowed(file, roots())));
      return (await onCard(paths)).length ? { copyTo: commands.copyFolder.get() } : {};
    });
  async function importResult(current: NonNullable<typeof importing>) {
    if (!current.done) return answer({ status: 'running', ...commands.importer.progress() });
    const done = await current.work;
    return answer({
      status: done.cancelled ? 'cancelled' : done.unfinished ? 'unfinished' : 'completed', shoot: done.shootId && shootIds().short(done.shootId), joined: done.joined, imported: done.imported.length, returned: done.found.length || undefined, already: done.already.length,
      copiedTo: done.copiedTo, copied: done.copied, notCopied: done.notCopied, otherFiles: done.otherFiles, diskFull: done.diskFull,
      errors: done.errors.slice(0, 20),
    });
  }
  tool('get_import', 'How your last import is going; waits up to 45 s for it to finish. Photos can be looked at while the rest arrive.', {}, async (_a, signal) => {
    const current = importing;
    if (!current) return answer({ status: 'none' });
    await until(() => current.done, signal);
    return importResult(current);
  });

  tool('contact_sheet', `Look at up to ${SHEET} photos at once in a numbered grid; green frame = pick, red = reject. The list gives the photo for each number.`,
    { shoot: z.string().optional(), photos: photosArg.optional(), flag: flagFilter.optional(), page: z.number().int().min(1).default(1), view: z.enum(['after', 'before']).default('after').describe('before: without any edits') },
    async (a) => {
      const all = chosen(a), page = all.slice((a.page - 1) * SHEET, a.page * SHEET), ids = photoIds();
      if (!page.length) throw new Error('No photos to show');
      const cells = await Promise.all(page.map(async (photo) => ({
        flag: photo.flag, picture: await thumbnails.get(a.view === 'before' ? { ...photo, recipe: asArrived(photo) } : photo).catch(() => null),
      })));
      return {
        pictures: [image(await contactSheet(cells))],
        value: { page: a.page, pages: Math.ceil(all.length / SHEET), photos: Object.fromEntries(page.map((photo, i) => [i + 1, `${ids.short(photo.id)} ${photo.name}`])) },
      };
    });

  tool('set_flags', 'Mark photos as picks or rejects, clear marks, or give stars. One undo step.',
    { pick: photosArg.optional(), reject: photosArg.optional(), clear: photosArg.optional(), stars: z.array(z.object({ photos: photosArg, stars: z.number().int().min(0).max(5) }).strict()).max(6).optional() },
    async (a) => {
      const known = photoIds(), group = randomUUID();
      const changes = [
        ...(['pick', 'reject'] as const).map((flag) => ({ ids: a[flag], patch: { flag } })),
        { ids: a.clear, patch: { flag: null } },
        ...(a.stars ?? []).map(({ photos, stars }) => ({ ids: photos, patch: { rating: stars } })),
      ].flatMap(({ ids, patch }) => (ids ? [{ ids: ids.map((id) => known.find(id)), patch }] : []));
      for (const { ids, patch } of changes) await service.metadata(ids, patch, { source: ME, group, label: 'Flags' });
      return answer({ changed: new Set(changes.flatMap(({ ids }) => ids)).size });
    });

  tool('edit_photos',
    `Change photos, all in one undo step. Each entry gives one edit to one or more photos: {photos: [id], patch: {exposure: 0.4, shadows: 15}}. Ranges: exposure -5..5 stops, other sliders -100..100 (grain, sharpening, noise and defringe 0..100), straighten -45..45 degrees clockwise. temperature + is warmer, tint + more magenta, vignette - darkens. crop is {x,y,width,height} 0..1 of the turned and straightened frame, null for all of it. look is {id, amount 0..100}: ${looks.map(({ id }) => id).join(', ')}. Returns the edits as they now are.`,
    { edits: z.array(agentEditSchema).min(1).max(500) },
    async (a) => {
      const known = photoIds(), next = new Map<string, { photo: Photo; recipe: Recipe }>();
      for (const edit of a.edits)
        for (const id of edit.photos.map((one) => known.find(one))) {
          const photo = service.photo(id);
          const before = edit.reset ? asArrived(photo) : (next.get(id)?.recipe ?? photo.recipe);
          const patch = toPatch(edit, before);
          if (edit.lens !== undefined) patch.lensProfile = edit.lens === null ? null : await lensProfile(id, edit.lens);
          next.set(id, { photo, recipe: { ...before, ...patch, crop: cropAfter(patch, before, photo) } });
        }
      await run('apply_batch_edits', {
        edits: [...next].map(([id, { photo, recipe }]) => ({
          id, expectedRevision: photo.revision,
          patch: Object.fromEntries(Object.entries(recipe).filter(([key, value]) => value !== photo.recipe[key as keyof Recipe])),
        })),
      });
      return answer({ photos: [...next.keys()].map((id) => ({ id: known.short(id), edit: compactEdit(service.photo(id)) })) });
    });

  tool('run_auto',
    'Let LumaFlux do the groundwork on a shoot or photos: pick (flags one frame of each near-identical set, rejects blurred and badly exposed ones, and leaves unflagged the other good frames of a set and sharp pictures with a soft face: look at those on a contact sheet and decide), straighten, crop (frames the people; skipped counts photos left whole, without clear people or room for them all), light, look. Uses the shoot\'s settings unless given. Leaves alone what a person has set. Waits up to 45 s; if still running, use get_auto.',
    { shoot: z.string().optional(), photos: photosArg.optional(), settings: autoSettingsSchema.partial().optional(), redo: z.boolean().optional().describe('Also replace crops, straightening and light that are already set') },
    async (a, signal, reply) => {
      const photos = chosen(a), shoot = a.shoot ? theShoot(a.shoot) : photos[0] && service.shoot(photos[0].shootId);
      const settings = { ...(shoot?.auto ?? defaultAutoSettings()), ...a.settings };
      commands.auto.start(photos.map(({ id }) => id), settings, a.redo, ME);
      const job = service.auto!;
      await finish({ done: () => job.status !== 'running', stopped: () => job.status === 'cancelled', stop: () => commands.auto.cancel(job.id) }, signal, reply);
      return answer(autoResult(job));
    });
  tool('get_auto', 'How the current or last run of Auto is going; waits up to 45 s for it to finish. While phase is choosing, measured counts the photos looked at and done stays 0.', {}, async (_a, signal) => {
    await until(() => service.auto?.status !== 'running', signal);
    return answer(service.auto ? autoResult(service.auto) : { status: 'none' });
  });

  tool('suggest', 'Measured starting values for photos as they are now, in the form edit_photos takes. Changes nothing. Look at the result; a suggestion does not know what the picture is about.',
    {
      photos: photosArg.max(50),
      what: z.array(z.enum(['light', 'crop', 'straighten', 'white_balance', 'lens'])).min(1),
      shape: cropShapeSchema.default('original').describe('For crop'),
      neutral: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]).optional().describe('For white_balance: a place on the uncropped photo that should be grey or white'),
    },
    async (a) => {
      const known = photoIds();
      const suggestions = [];
      for (const { id } of thePhotos(a.photos)) {
        const patch: Partial<Recipe> = {}, more: Record<string, unknown> = {};
        // In the order they build on each other.
        const recipe = () => ({ ...service.photo(id).recipe, ...patch });
        if (a.what.includes('straighten')) Object.assign(patch, await run('suggest_straighten', { id, recipe: recipe() }));
        if (a.what.includes('crop')) {
          const found = (await run('suggest_crop', { id, recipe: recipe(), shape: a.shape })) as { crop: Recipe['crop']; everyone: boolean } | null;
          if (found) patch.crop = found.crop;
          if (!found) more.crop = 'No clear people found';
          else if (!found.everyone) more.crop = 'This shape cannot hold everyone';
        }
        if (a.what.includes('white_balance')) Object.assign(patch, await run('suggest_white_balance', { id, recipe: recipe(), at: a.neutral }));
        if (a.what.includes('light')) Object.assign(patch, await run('suggest_light', { id, recipe: recipe() }));
        if (a.what.includes('lens')) {
          more.lens = ((await run('get_lens_match', { id })) as { message: string }).message;
          more.lenses = ((await run('list_lenses', { id })) as unknown[]).slice(0, 10);
        }
        suggestions.push({ photos: [known.short(id)], patch, ...more });
      }
      return answer({ edits: suggestions });
    });

  tool('check_photo',
    `Look at one finished photo with its numbers. view: after; compare (before left, after right); zoom (part of it at full size, to judge focus, noise and repairs). Numbers are of the finished picture: mean, median, low, high and contrast 0-1; black/white % clipped; warmth (+ warm) and tint (+ magenta) of the grey parts, near 0 is neutral. Faces are the ${FACES} largest, as boxes in the picture, 0..1.`,
    { photo: z.string(), view: z.enum(['after', 'compare', 'zoom']).default('after'), at: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]).optional().describe('For zoom: the middle, 0..1 in the finished picture; the largest face by default') },
    async (a) => {
      const [found] = thePhotos([a.photo]) as [Photo];
      const photo = { ...found, measures: await commands.measurer.get(found) };
      const { path, recipe } = photo, before = asArrived(photo), faces = facesInPicture(photo).sort((one, two) => two.box[2]! * two.box[3]! - one.box[2]! * one.box[3]!).slice(0, FACES);
      const encode = (which: Recipe, maxEdge?: number, region?: { x: number; y: number; width: number; height: number }) =>
        engine.encode({ path, recipe: which, format: 'jpeg', quality: 85, maxEdge, region, metadata: false, priority: 'visible' });
      const compare = a.view === 'compare';
      const [stats, statsBefore] = await Promise.all([engine.stats(path, recipe), compare ? engine.stats(path, before) : null]);
      let picture: Uint8Array;
      if (a.view === 'zoom') {
        const size = outputSize(photo, recipe), width = Math.min(1, 1200 / size.width), height = Math.min(1, 900 / size.height);
        const [largest] = faces;
        const [x, y] = a.at ?? (largest ? [largest.box[0]! + largest.box[2]! / 2, largest.box[1]! + largest.box[3]! / 2] : [0.5, 0.5]);
        const place = (middle: number, length: number) => Math.max(0, Math.min(1 - length, middle - length / 2));
        picture = await encode(recipe, undefined, { x: place(x!, width), y: place(y!, height), width, height });
      } else if (compare) picture = await sideBySide(...(await Promise.all([encode(before, 776), encode(recipe, 776)])));
      else picture = await encode(recipe, 1024);
      return {
        pictures: [image(picture)],
        value: { ...compactPhoto(photo, photoIds().short(photo.id)), crop: compactCrop(photo), stats: compactStats(stats), ...(statsBefore && { before: compactStats(statsBefore) }), faces },
      };
    });

  tool('undo', 'Take back the last change made in LumaFlux, whoever made it, or do it again with redo. Says what it was. A whole import is one change.', { redo: z.boolean().optional() }, async (a) => {
    const step = (await run(a.redo ? 'redo' : 'undo')) as { ids: string[]; label: string } | null;
    return answer(step ? { label: step.label, photos: step.ids.length } : { nothing: true });
  });

  tool('export', 'Save finished pictures into a folder; nothing is overwritten, and files gives the names they really got. Look at them with check_export afterwards. A shoot exports everything that is not rejected unless flag says otherwise. Only when the person asked for it.',
    {
      shoot: z.string().optional(), photos: photosArg.optional(), flag: flagFilter.optional(),
      directory: z.string(), format: z.enum(['jpeg', 'png', 'webp']).default('jpeg'), quality: z.number().int().min(1).max(100).default(90).describe('The most wanted: lowered, down to 80, where a file would be larger than its original'),
      longEdge: z.number().int().min(16).max(20000).optional().describe('In pixels; full size by default'),
      naming: exportNamingSchema.optional().describe('How the files are called: prefix, base (the photo\'s own name, or custom for all) and suffix (number from start, date, or text). Own names by default. Several photos under one custom name need suffix number; otherwise they become Gala, Gala-1, Gala-2. Numbers follow shoot and time taken'),
    },
    async (a, signal, reply) => {
      const photos = chosen({ ...a, flag: a.flag ?? (a.photos ? undefined : 'not-rejected') });
      if (!photos.length) throw new Error('No photos to export');
      const { id } = await commands.exports.start({
        ids: photos.map((photo) => photo.id), directory: await assertAllowed(a.directory, roots()), format: a.format, quality: a.quality, maxDimension: a.longEdge, ...(a.naming && { naming: a.naming }),
      });
      // Old exports drop off the list once they are over.
      const status = () => service.jobs.find((job) => job.id === id)?.status;
      await finish({ done: () => !going(status()), stopped: () => status() === 'cancelled', stop: () => commands.exports.cancel(id) }, signal, reply);
      return exportResult(id);
    }, async (a) => {
      await assertAllowed(a.directory, roots());
      return {};
    });
  tool('get_export', 'How an export is going; waits up to 45 s for it to finish.', { job: z.string() }, async (a, signal) => {
    await until(() => !going(commands.exports.get(a.job).status), signal);
    return exportResult(a.job);
  });
  tool('check_export', `Look at exported files as they were written: up to ${SHEET} in a numbered grid, or one large with file. Says each one's real format, size in pixels and bytes. gone counts files moved or deleted since. While status is running, more files are still to come.`,
    { job: z.string(), file: z.number().int().min(1).optional().describe('One file, by its number in the grid'), page: z.number().int().min(1).default(1) },
    async (a) => {
      const { status, done, total, outputs, errors } = commands.exports.get(a.job);
      const progress = { status, done, total, failed: errors.length };
      const from = a.file ? a.file - 1 : (a.page - 1) * SHEET, files = outputs.slice(from, a.file ? a.file : from + SHEET);
      if (!files.length) throw new Error(outputs.length ? `There are ${outputs.length} files${going(status) ? ' so far' : ''}` : `This export ${going(status) ? 'has written no files yet' : 'wrote no files'}: ${status}, ${done} of ${total} done, ${errors.length} failed`);
      // The folder may have been closed to assistants since.
      await assertAllowed(path.dirname(files[0]!), roots());
      const read = await Promise.all(files.map((file) => assertAllowed(file, roots()).then(fileFacts).catch(() => null)));
      const names = (index: number) => path.basename(files[index]!);
      if (a.file) {
        const [facts] = read;
        if (!facts) throw new Error(`${names(0)} is no longer there or cannot be read`);
        return { pictures: [image(await shownFile(files[0]!, 1280))], value: { ...progress, file: files[0], ...facts } };
      }
      const cells = await Promise.all(files.map(async (file, i) => ({ flag: null, picture: read[i] ? await shownFile(file, 480).catch(() => null) : null })));
      return {
        pictures: [image(await contactSheet(cells, from + 1))],
        value: {
          ...progress, page: a.page, pages: Math.ceil(outputs.length / SHEET), folder: path.dirname(files[0]!), gone: read.filter((facts) => !facts).length || undefined,
          files: Object.fromEntries(read.map((facts, i) => [from + i + 1, facts ? `${names(i)} ${facts.format} ${facts.width}x${facts.height} ${facts.bytes} bytes` : `${names(i)} is not there or cannot be read`])),
        },
      };
    });
  function exportResult(id: string) {
    const { status, total, done, outputs, errors } = commands.exports.get(id);
    return answer({ job: id, status, total, done, files: outputs.slice(0, 50), errors: errors.slice(0, 20).map(({ message }) => message) });
  }
  return tools;
}
