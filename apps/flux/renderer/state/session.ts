import {
  cropShapes, largestCrop, mirrorPatch, recipeGroups, shownCrop, turnPatch,
  type AutoSettings, type ExportOptions, type Flag, type Photo, type Recipe, type RecipeGroup,
} from '@lumacast/photo-model';
import { resolveSelection, type SelectionModifiers } from '@lumacast/selection';
import type { DesktopAPI } from '../../shared/desktop-api';
import { aspectOf, withShape, type Shape } from '../stage/crop-frame';
import { applyDelta } from './catalog';
import { savePrefs, type Prefs } from './prefs';
import { exportProblem, problemWords } from './problem';
import { emptyRail, type Filter, type Rail, type Sort, type StarRule, type State, type Store, type Tool } from './store';
import { activePhoto, changed, libraryPhotos, railFor, shootCounts, shownPhotos, shownRecipe, targets, withoutPart } from './view';

export interface Notice { title: string; description?: string; tone?: 'info' | 'success' | 'warning' | 'error'; action?: { label: string; onClick: () => void } }
export type Change = Partial<Recipe> | ((photo: Photo, recipe: Recipe) => Partial<Recipe> | null);

export const plural = (count: number, one = 'photo', many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** Photos the engine is asked about at the same time. */
const AT_ONCE = 4;

export type Session = ReturnType<typeof createSession>;

/** Everything the window can do. Components read the store and call these. */
export function createSession({ store, api, notify }: { store: Store; api: DesktopAPI; notify: (notice: Notice) => void }) {
  const { get, set } = store;
  let anchor: string | null = null;
  /** Nobody has chosen a photo in this shoot yet, so photos that arrive earlier in the order take the first place. */
  let untouched = false;
  /** What was open and selected in Library when Edit opened, to find it again. */
  let left: Pick<State, 'active' | 'selected'> = { active: null, selected: [] };
  const fail = (title: string) => (error: unknown) => notify({ title, description: problemWords(error), tone: 'error' });

  // Reading the library

  let reading: Promise<void> | null = null;
  let again = false;
  /** One read at a time; a change during a read asks for one more. */
  function refresh(): Promise<void> {
    if (reading) { again = true; return reading; }
    reading = (async () => {
      do {
        again = false;
        const { version, ready } = get();
        const delta = await api.command('get_app_delta', ready ? { since: version } : {});
        const before = get();
        set((state) => settled({ ...state, ...applyDelta(state, delta), ready: true }, before));
        announceExports(before, get());
      } while (again);
    })().finally(() => { reading = null; });
    return reading;
  }

  /** Keeps a photo on the stage when the one that was there has left the list: the next one, or the last. */
  function settled(state: State, before: State): Partial<State> {
    const byAge = [...state.shoots].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), found = shootCounts(state);
    // A shoot on a disk that is not connected is no place to start.
    const newest = (byAge.find(({ id }) => found.get(id)?.here) ?? byAge[0])?.id ?? null;
    const shoot = state.shoots.some(({ id }) => id === state.shoot) ? state.shoot : newest;
    // What came along to Edit was of the shoot that was open.
    const next = { ...state, shoot, ...(shoot === state.shoot ? {} : { view: 'library' as const, rail: emptyRail }) };
    const shown = shownPhotos(next), here = new Set(shown.map(({ id }) => id));
    if (next.importing && untouched && shown[0]) return { ...next, active: shown[0].id, selected: [shown[0].id] };
    if (next.active && here.has(next.active)) {
      const selected = next.selected.filter((id) => here.has(id));
      return { ...next, selected: selected.length === next.selected.length ? next.selected : selected };
    }
    const old = shoot === before.shoot ? shownPhotos(before) : [];
    const at = old.findIndex(({ id }) => id === next.active);
    const active = (at < 0 ? undefined : old.slice(at + 1).find(({ id }) => here.has(id)) ?? old.slice(0, at).reverse().find(({ id }) => here.has(id)))?.id ?? shown[0]?.id ?? null;
    return { ...next, active, selected: active ? [active] : [], mask: null, spot: null };
  }

  const announced = new Set<string>();
  function announceExports(before: State, after: State) {
    for (const job of after.jobs) {
      const old = before.jobs.find(({ id }) => id === job.id);
      if (!old || announced.has(job.id) || job.status === 'queued' || job.status === 'running') continue;
      if (old.status !== 'queued' && old.status !== 'running') continue;
      announced.add(job.id);
      const show = { label: 'Show', onClick: () => void api.revealExport(job.id).catch(fail('Could not open the folder')) };
      if (job.errors.length) notify({ title: `${plural(job.errors.length)} could not be exported`, description: exportProblem(job), tone: 'error', ...(job.outputs.length ? { action: show } : {}) });
      else if (job.outputs.length) notify({ title: `${plural(job.outputs.length)} exported`, tone: 'success', action: show });
    }
  }

  // Which photo

  function open(id: string | null, selected: readonly string[] = id ? [id] : []) {
    untouched = false;
    if (get().active === id) { set({ selected }); return; }
    set({ active: id, selected, mask: null, spot: null, picking: false, compare: false, shape: null });
  }
  function select(id: string, keys: SelectionModifiers = {}) {
    const state = get();
    const next = resolveSelection(shownPhotos(state).map((photo) => photo.id), state.selected, anchor ?? state.active, id, keys);
    anchor = next.anchorId;
    // Taking a photo out of the selection leaves the rest, with one of them on the stage.
    if (next.selectedIds.includes(id)) open(id, next.selectedIds);
    else if (next.selectedIds.length) open(state.active && next.selectedIds.includes(state.active) ? state.active : next.selectedIds[0]!, next.selectedIds);
  }
  function neighbour(by: number): string | null {
    const shown = shownPhotos(get()), at = shown.findIndex(({ id }) => id === get().active);
    return shown[Math.max(0, Math.min(shown.length - 1, at + by))]?.id ?? null;
  }
  function go(by: number, extend = false) {
    const id = neighbour(by);
    if (id && id !== get().active) select(id, { shiftKey: extend });
    else if (id && !extend) open(id);
  }

  // Library and Edit

  /** Opens Edit on this photo, or on the one that is open, with the chosen ones beside it. */
  function showEdit(id = get().active) {
    const state = get(), photo = id ? state.photos.get(id) : undefined;
    if (state.view === 'edit') { if (photo) open(photo.id); return; }
    untouched = false;
    anchor = null;
    left = { active: state.active, selected: state.selected };
    const rail = { ...railFor(state), opened: photo ? { id: photo.id, flag: photo.flag } : null };
    set(settled({ ...state, view: 'edit', rail, active: photo?.id ?? null, selected: photo ? [photo.id] : [] }, state));
  }
  /** Back to the same photos, with the one from Edit open when it is among them. */
  function showLibrary() {
    const state = get();
    if (state.view === 'library') return;
    anchor = null;
    const here = new Set(libraryPhotos(state).map(({ id }) => id)), several = left.selected.filter((id) => here.has(id));
    const fits = (id: string | null) => id !== null && (several.length > 1 ? several.includes(id) : here.has(id));
    const active = [state.active, left.active, several[0] ?? null].find(fits) ?? null;
    const next = { ...state, view: 'library' as const, tool: 'adjust' as const, mask: null, spot: null, picking: false, compare: false, active };
    set(settled({ ...next, selected: several.length > 1 ? several : active ? [active] : [] }, state));
  }

  // Changing photos. The screen changes at once; the library is told in order, one change after another.

  let queue: Promise<unknown> = Promise.resolve();
  /** After the changes made before it, and before the ones made after it. Say which photos it is for before calling this: by its turn another one may be open. */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  }
  /** Edits made while one key is held are one undo step. */
  let heldKey: string | undefined;
  const holdKey = (held: boolean) => { heldKey = held ? crypto.randomUUID() : undefined; };
  const patchFor = (state: State, photo: Photo, change: Change) => (typeof change === 'function' ? change(photo, shownRecipe(state, photo)) : change);

  /** Shows a change that is still being made, on every photo it will apply to. */
  function draft(change: Change, ids: readonly string[] = get().selected) {
    untouched = false;
    set((state) => ({ drafts: withPatches(state, change, ids).drafts }));
  }
  function withPatches(state: State, change: Change, ids: readonly string[]) {
    const drafts = { ...state.drafts }, patches = new Map<string, Partial<Recipe>>();
    for (const id of ids) {
      const photo = state.photos.get(id), patch = photo && patchFor(state, photo, change);
      if (!patch) continue;
      patches.set(id, patch);
      drafts[id] = { ...drafts[id], ...patch };
    }
    return { drafts, patches };
  }
  function drop(held: Readonly<Record<string, Partial<Recipe>>>, ids: Iterable<string>) {
    set((state) => {
      const drafts = { ...state.drafts };
      // A draft that has moved on belongs to the next change.
      for (const id of ids) if (drafts[id] === held[id]) delete drafts[id];
      return { drafts };
    });
  }
  function cancelDraft() { set({ drafts: {} }); }

  function edit(change: Change, ids: readonly string[] = get().selected): Promise<void> {
    untouched = false;
    const { drafts, patches } = withPatches(get(), change, ids);
    if (!patches.size) return Promise.resolve();
    set({ drafts });
    const editSessionId = heldKey;
    const send = async () => {
      const edits = [...patches].flatMap(([id, patch]) => {
        const photo = get().photos.get(id);
        if (!photo) return [];
        const after = changed(photo, patch), whole = { ...patch, crop: after.crop };
        const same = (Object.keys(whole) as (keyof Recipe)[]).every((key) => JSON.stringify(photo.recipe[key]) === JSON.stringify(after[key]));
        return same ? [] : [{ id, expectedRevision: photo.revision, patch: whole.crop === photo.recipe.crop ? patch : whole }];
      });
      if (edits.length) await api.command('apply_batch_edits', { edits, ...(editSessionId ? { editSessionId } : {}) });
    };
    return inTurn(async () => {
      try {
        // Someone else (the assistant, Auto) may have changed the photo first. Its other settings are kept.
        await send().catch(async () => { await refresh(); await send(); });
      } catch (error) {
        fail('Could not save this change')(error);
      }
      await refresh().catch(fail('Could not read the library'));
      drop(drafts, patches.keys());
    });
  }

  /** Takes a part out of a mask of the open photo; the one before it opens. */
  function removePart(id: string, index: number) {
    const { active, part } = get();
    if (!active) return;
    if (part?.mask === id && index <= part.index) set({ part: { mask: id, index: Math.max(0, part.index - 1) } });
    void edit((_photo, recipe) => ({ masks: recipe.masks.map((mask) => (mask.id === id && mask.parts.length > 1 ? withoutPart(mask, index) : mask)) }), [active]);
  }

  async function mark(marks: { flag?: Flag | null; rating?: number }, { advance = false } = {}) {
    untouched = false;
    const { selected, prefs, active } = get();
    if (!selected.length) return;
    const next = advance && prefs.advance && selected.length === 1 ? neighbour(1) : null;
    if (next && next !== active) select(next);
    await inTurn(() => api.command('update_photos_metadata', { ids: [...selected], ...marks }).then(refresh)).catch(fail('Could not save this change'));
  }

  function copy() {
    const photo = activePhoto(get());
    if (photo) set({ copied: shownRecipe(get(), photo) });
  }
  function paste(groups: readonly RecipeGroup[] = ['light', 'color', 'effects', 'detail', 'lens']) {
    const { copied } = get();
    if (copied) void edit(Object.fromEntries(groups.flatMap((group) => recipeGroups[group]).map((key) => [key, copied[key]])));
  }
  async function reset() {
    const ids = targets(get()).map(({ id }) => id);
    await inTurn(async () => {
      const photos = ids.flatMap((id) => { const photo = get().photos.get(id); return photo ? [{ id, expectedRevision: photo.revision }] : []; });
      if (photos.length) await api.command('reset_edits', { photos }).then(refresh);
    }).catch(fail('Could not reset'));
  }

  /** With a `step`, only while that one is still the last. Says whether anything was taken back. */
  async function travel(way: 'undo' | 'redo', step?: string): Promise<boolean> {
    try {
      const result = await inTurn(async () => {
        const done = way === 'undo' ? await api.command('undo', step ? { step } : undefined) : await api.command('redo');
        await refresh();
        return done;
      });
      if (!result) return false;
      const id = result.ids.find((one) => get().photos.has(one));
      const photo = id ? get().photos.get(id) : undefined;
      if (!photo || photo.missing || result.ids.includes(get().active ?? '')) return true;
      // What was taken back should be seen.
      if (!shownPhotos(get()).some((one) => one.id === id)) set((state) => settled({
        ...state, shoot: photo.shootId, active: photo.id, selected: [photo.id],
        ...(state.view === 'edit' && photo.shootId === state.shoot ? { rail: { ...state.rail, opened: { id: photo.id, flag: photo.flag } } } : { filter: 'all' as const, stars: null }),
      }, state));
      else open(photo.id);
    } catch (error) { fail(way === 'undo' ? 'Could not undo' : 'Could not redo')(error); }
    return true;
  }

  // What the engine suggests

  /** Asks about each photo, then makes one change of the answers. Says whether there were any, or null when every photo failed. */
  async function suggest(kind: NonNullable<State['asking']>, title: string, ask: (photo: Photo, recipe: Recipe) => Promise<Partial<Recipe> | null>, ids: readonly string[] = get().selected) {
    set({ asking: kind });
    const found = new Map<string, Partial<Recipe> | null>(), failures: unknown[] = [], waiting = [...ids];
    async function askNext() {
      for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
        const photo = get().photos.get(id);
        try { if (photo) found.set(id, await ask(photo, shownRecipe(get(), photo))); } catch (error) { failures.push(error); }
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, askNext));
    set({ asking: null });
    // One photo that cannot be read does not cost the others their answer.
    if (failures.length) fail(ids.length > 1 ? `${title} of ${plural(failures.length)}` : title)(failures[0]);
    await edit((photo) => found.get(photo.id) ?? null, ids);
    return found.size ? [...found.values()].some(Boolean) : null;
  }
  const autoLight = () => suggest('light', 'Could not set the light', (photo, recipe) => api.command('suggest_light', { id: photo.id, recipe }));
  async function autoBalance() {
    let sure = false;
    const answered = await suggest('color', 'Could not set the color', async (photo, recipe) => {
      const found = await api.command('suggest_white_balance', { id: photo.id, recipe });
      // Nothing to correct also means nothing white was found to go by.
      if (found.temperature || found.tint) sure = true;
      return found.temperature || found.tint ? found : null;
    });
    if (!sure && answered !== null) notify({ title: 'No clear white found, use the picker' });
  }
  async function pickBalance(at: [number, number]) {
    const { active } = get();
    set({ picking: false });
    if (active) await suggest('color', 'Could not set the color', (photo, recipe) => api.command('suggest_white_balance', { id: photo.id, recipe, at }), [active]);
  }
  async function autoStraighten() {
    const found = await suggest('straighten', 'Could not find the tilt', (photo, recipe) => api.command('suggest_straighten', { id: photo.id, recipe }));
    if (found === false) notify({ title: 'No clear line found' });
  }
  async function framePeople(shape: Shape) {
    let framed = false;
    const found = await suggest('people', 'Could not find the crop', async (photo, recipe) => {
      const aspect = aspectOf(shape, photo, recipe), known = cropShapes.find(([, , value]) => value !== null && aspect !== null && Math.abs(value - aspect) < 0.001);
      const answer = await api.command('suggest_crop', { id: photo.id, recipe, shape: known?.[0] ?? 'original' });
      if (!answer) return null;
      const crop = aspect === null || known ? answer.crop : withShape(answer.crop, aspect, photo, recipe), now = shownCrop(photo, recipe);
      if ((['x', 'y', 'width', 'height'] as const).some((side) => Math.abs(crop[side] - now[side]) > 0.001)) return { crop };
      framed = true;
      return null;
    });
    if (found === false) notify({ title: framed ? 'Already framed' : 'No clear people found' });
  }

  /** Worked out for each photo, over the middle of the picture. */
  const setShape = (shape: Shape) => {
    set({ shape });
    if (shape.id === 'free') return;
    void edit((photo, recipe) => ({ crop: shape.id === 'original' && !shape.swap ? null : largestCrop(photo, recipe, aspectOf(shape, photo, recipe) ?? undefined) }));
  };
  const turn = (direction: 1 | -1) => edit((_photo, recipe) => turnPatch(recipe, direction));
  const mirror = (axis: 'x' | 'y') => edit((_photo, recipe) => mirrorPatch(recipe, axis));

  // Shoots

  async function importPaths(paths: readonly string[], shootId?: string) {
    if (!paths.length) return;
    const known = new Set(get().shoots.map(({ id }) => id));
    set({ importing: { done: 0, total: 0 } });
    let opened = false;
    // The new shoot opens as soon as it is there, so culling can start while photos arrive.
    const stop = store.subscribe(() => {
      const fresh = opened || shootId ? undefined : get().shoots.find(({ id }) => !known.has(id));
      if (fresh) { opened = true; openShoot(fresh.id); }
    });
    const timer = window.setInterval(() => void api.command('import_progress').then((progress) => { if (progress && get().importing) set({ importing: progress }); }).catch(() => undefined), 250);
    try {
      const result = await api.command('import_photos', { paths: [...paths], ...(shootId ? { shootId } : {}) });
      await refresh();
      const target = result.shootId ?? get().photos.get(result.already[0] ?? '')?.shootId;
      if (target && target !== get().shoot && (!opened || !result.imported.length)) openShoot(target);
      if (result.errors.length) notify({ title: `${plural(result.errors.length, 'file')} could not be read`, description: result.errors[0]!.path.split(/[\\/]/).pop(), tone: 'warning' });
      else if (!result.imported.length && !result.found.length) notify({ title: result.already.length ? 'These photos are already here' : 'No photos found' });
      else if (result.already.length) notify({ title: `${plural(result.already.length)} already here` });
    } catch (error) { fail('Could not import')(error); } finally {
      stop();
      window.clearInterval(timer);
      set({ importing: null });
    }
  }
  async function chooseImport(folder: boolean, shootId?: string) {
    if (!get().importing) await api.chooseImport(folder).then((paths) => importPaths(paths, shootId)).catch(fail('Could not import'));
  }
  const cancelImport = () => void api.command('cancel_import').catch(fail('Could not stop the import'));
  function openShoot(id: string) {
    anchor = null;
    untouched = true;
    set((state) => settled({ ...state, view: 'library', rail: emptyRail, shoot: id, filter: 'all', stars: null, active: null, selected: [], zoom: 'fit' }, { ...state, shoot: null }));
  }
  /** Says what is gone. Its Undo brings back just that, also when other changes came after it. */
  function removed(title: string, ids: readonly string[]) {
    const { step } = get().history;
    async function back() {
      if (step && await travel('undo', step)) return;
      if (ids.length) await restore(ids);
      else notify({ title: 'There are newer changes', description: 'Undo those first.' });
    }
    notify({ title, action: { label: 'Undo', onClick: () => void back() } });
  }
  const renameShoot = (id: string, name: string) => void api.command('rename_shoot', { id, name }).then(refresh).catch(fail('Could not rename'));
  async function removeShoot(id: string) {
    const name = get().shoots.find((shoot) => shoot.id === id)?.name ?? 'Shoot', ids = [...get().photos.values()].filter(({ shootId }) => shootId === id).map((photo) => photo.id);
    await inTurn(() => api.command('remove_shoot', { id }).then(refresh)).then(() => removed(`${name} removed`, ids)).catch(fail('Could not remove'));
  }
  async function remove(ids: readonly string[] = get().selected) {
    if (!ids.length) return;
    await inTurn(() => api.command('remove_photos_from_library', { ids: [...ids] }).then(refresh))
      .then(() => removed(`${plural(ids.length)} removed`, ids)).catch(fail('Could not remove'));
  }
  const restore = (ids: readonly string[]) => inTurn(() => api.command('restore_photos_to_library', { ids: [...ids] }).then(refresh)).catch(fail('Could not bring them back'));

  // Longer work

  async function runAuto(settings: AutoSettings, ids: readonly string[], redo: boolean) {
    set({ autoOpen: false });
    await inTurn(() => api.command('start_auto', { ids: [...ids], settings, redo }).then(refresh)).catch(fail('Auto could not start'));
  }
  const saveAuto = (id: string, auto: AutoSettings) => void api.command('set_shoot_auto', { id, auto }).then(refresh).catch(fail('Could not save'));
  function saveNotes(id: string, notes: string) {
    const shoot = get().shoots.find((one) => one.id === id);
    if (shoot) saveAuto(id, { ...shoot.auto, notes });
  }
  const cancelAuto = () => void api.command('cancel_auto').then(refresh).catch(fail('Could not stop Auto'));
  async function exportPhotos(options: Omit<ExportOptions, 'ids'>, ids: readonly string[]) {
    await inTurn(() => api.command('export_photos', { ...options, ids: [...ids] }).then(refresh));
  }
  const cancelExport = (id: string) => void api.command('cancel_export_job', { id }).then(refresh).catch(fail('Could not stop the export'));

  // The window

  const openSettings = () => set({ dialog: 'settings' });
  function setPrefs(change: Partial<Prefs>) {
    set((state) => ({ prefs: { ...state.prefs, ...change } }));
    savePrefs(get().prefs);
  }
  function setTool(tool: Tool) {
    untouched = false;
    // The tools are in Edit, their settings in the property panel.
    showEdit();
    set({ tool, picking: false, mask: null, spot: null, ...(tool === 'crop' ? { zoom: 'fit' as const } : {}), ...(tool === 'adjust' ? {} : { prefs: { ...get().prefs, inspector: true } }) });
  }
  function setFilter(filter: Filter) { set((state) => settled({ ...state, filter }, state)); }
  function setStars(stars: StarRule | null) { set((state) => settled({ ...state, stars }, state)); }
  /** A filter set by hand is taken as it is: a photo that does not fit it leaves, also the one that was opened. */
  function setRail(change: Partial<Pick<Rail, 'selected' | 'marks' | 'stars'>>) {
    set((state) => {
      const came = railFor({ ...state, selected: left.selected, rail: emptyRail }), rail = { ...state.rail, ...change, opened: null };
      const words = ({ selected, marks, stars }: Rail) => JSON.stringify([selected || marks, stars]);
      return settled({ ...state, rail: { ...rail, own: words(rail) !== words(came) } }, state);
    });
  }
  function setSort(sort: Sort) { set({ sort }); }

  function start() {
    const stop = api.onChange(() => void refresh().catch(fail('Could not read the library')));
    void refresh().catch(fail('Could not read the library'));
    void api.takeRecoveryNotice().then((notice) => {
      if (notice) notify({ title: 'The library was damaged and has been restored', description: notice.damagedPath, tone: 'warning' });
    }).catch(() => undefined);
    return stop;
  }

  return {
    start, refresh, select, go, open, showEdit, showLibrary, draft, cancelDraft, edit, holdKey, removePart, mark, copy, paste, reset, travel,
    autoLight, autoBalance, pickBalance, autoStraighten, framePeople, setShape, turn, mirror,
    importPaths, chooseImport, cancelImport, openShoot, renameShoot, removeShoot, remove, restore,
    runAuto, saveAuto, saveNotes, cancelAuto, exportPhotos, cancelExport, setPrefs, openSettings, setTool, setFilter, setStars, setRail, setSort, fail, notify,
  };
}
