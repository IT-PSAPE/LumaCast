import { largestCrop, mirrorPatch, recipeGroups, shownCrop, turnPatch, type Flag, type Photo, type Recipe } from '@lumacast/photo-model';
import { resolveSelection, type SelectionModifiers } from '@lumacast/selection';
import { aspectOf, orWhole, swapped, turned } from '../stage/crop-frame';
import { createAuto } from './auto';
import { applyDelta } from './catalog';
import { savePrefs, type Prefs } from './prefs';
import { problemWords } from './problem';
import { createShoots } from './shoots';
import { emptyRail, type Filter, type Rail, type SettingsPage, type Sort, type State, type Tool } from './store';
import { createTransfer } from './transfer';
import { activePhoto, activeRatio, activeRecipe, changed, importProgress, libraryPhotos, openRestored, railFor, shootCounts, shownPhotos, shownRecipe, targets, withoutPart } from './view';
import type { Change, Work } from './work';

/** What Paste brings along. */
const PASTED = ['light', 'color', 'effects', 'detail', 'lens'] as const;

export type Session = ReturnType<typeof createSession>;

/** Everything the window can do. Components read the store and call these. */
export function createSession({ store, api, notify, dismiss }: Pick<Work, 'store' | 'api' | 'notify' | 'dismiss'>) {
  const { get, set } = store;
  let anchor: string | null = null;
  /** Nobody has chosen a photo in this shoot yet, so photos that arrive earlier in the order take the first place. */
  let untouched = true;
  /** What was open and selected in Library when Edit opened, to find it again. */
  let left: Pick<State, 'active' | 'selected'> = { active: null, selected: [] };
  const fail = (title: string) => (error: unknown) => notify({ title, description: problemWords(error), tone: 'error' });
  /** Which change was the last to each setting of each photo, counted as they are made and not as they are saved. */
  const newest = new Map<string, number>();
  let made = 0;
  /** Notes a change as it is made. When it cannot be saved, `failed` offers it again for the photos where nothing newer was done to the same settings. */
  function noted<T extends object>(parts: ReadonlyMap<string, T>, read: (photo: Photo) => T, again: (ids: string[]) => unknown) {
    const at = ++made, keysOf = (id: string) => Object.keys(parts.get(id)!) as (keyof T)[];
    for (const id of parts.keys()) for (const key of keysOf(id)) newest.set(`${id}/${String(key)}`, at);
    const saved = (id: string) => { const photo = get().photos.get(id); return photo && JSON.stringify(keysOf(id).map((key) => read(photo)[key])); };
    return { failed(error: unknown) {
      const was = new Map([...parts.keys()].map((id) => [id, saved(id)]));
      const asItWas = (id: string) => was.get(id) !== undefined && saved(id) === was.get(id) && keysOf(id).every((key) => newest.get(`${id}/${String(key)}`) === at && !(key in (get().drafts[id] ?? {})));
      notify({ title: 'Could not save this change', description: problemWords(error), tone: 'error', action: { label: 'Try again', onClick: () => {
        const ids = [...parts.keys()].filter(asItWas);
        if (ids.length) void again(ids);
        else notify({ title: 'There is a newer change', description: 'Nothing was done.' });
      } } });
    } };
  }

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
    if (importProgress(next) && untouched && shown[0]) return { ...next, active: shown[0].id, selected: [shown[0].id] };
    if (next.active && here.has(next.active)) {
      const selected = next.selected.filter((id) => here.has(id));
      return { ...next, selected: selected.length === next.selected.length ? next.selected : selected };
    }
    const old = shoot === before.shoot ? shownPhotos(before) : [];
    const at = old.findIndex(({ id }) => id === next.active);
    const active = (at < 0 ? undefined : old.slice(at + 1).find(({ id }) => here.has(id)) ?? old.slice(0, at).reverse().find(({ id }) => here.has(id)))?.id ?? shown[0]?.id ?? null;
    return { ...next, active, selected: active ? [active] : [], mask: null, spot: null };
  }

  // Which photo

  function open(id: string | null, selected: readonly string[] = id ? [id] : []) {
    untouched = false;
    if (get().active === id) { set({ selected }); return; }
    set({ active: id, selected, mask: null, spot: null, picking: false, compare: false, ratio: null });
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
    const attempt = noted<Partial<Recipe>>(patches, (photo) => photo.recipe, (same) => edit((photo) => patches.get(photo.id) ?? null, same));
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
      let problem: unknown;
      try {
        // Someone else (the assistant, Auto) may have changed the photo first. Its other settings are kept.
        await send().catch(async () => { await refresh(); await send(); });
      } catch (error) {
        problem = error;
      }
      await refresh().catch(fail('Could not read the library'));
      drop(drafts, patches.keys());
      if (problem !== undefined) attempt.failed(problem);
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
    const save = (ids: readonly string[]): Promise<void> => {
      const attempt = noted<{ flag?: Flag | null; rating?: number }>(new Map(ids.map((id) => [id, marks])), (photo) => photo, save);
      return inTurn(() => api.command('update_photos_metadata', { ids: [...ids], ...marks }).then(refresh)).catch(attempt.failed);
    };
    await save(selected);
  }

  function copy() {
    const photo = activePhoto(get());
    if (photo) set({ copied: shownRecipe(get(), photo) });
  }
  /** The crop stays: it is about one picture. */
  function paste() {
    const { copied } = get();
    if (copied) void edit(Object.fromEntries(PASTED.flatMap((group) => recipeGroups[group]).map((key) => [key, copied[key]])));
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
        const { active } = get(), before = activeRecipe(get());
        const done = way === 'undo' ? await api.command('undo', step ? { step } : undefined) : await api.command('redo');
        await refresh();
        if (get().active === active) set((state) => openRestored(state.tool, before, activeRecipe(state)));
        return done;
      });
      if (!result) return false;
      const id = result.ids.find((one) => get().photos.has(one));
      const photo = id ? get().photos.get(id) : undefined;
      if (!photo || photo.missing || result.ids.includes(get().active ?? '')) return true;
      // What was taken back should be seen.
      if (!shownPhotos(get()).some((one) => one.id === id)) set((state) => settled({
        ...state, shoot: photo.shootId, active: photo.id, selected: [photo.id],
        ...(state.view === 'edit' && photo.shootId === state.shoot ? { rail: { ...state.rail, opened: { id: photo.id, flag: photo.flag } } } : { filter: 'all' as const }),
      }, state));
      else open(photo.id);
    } catch (error) { fail(way === 'undo' ? 'Could not undo' : 'Could not redo')(error); }
    return true;
  }

  /** The largest frame of this ratio, over the middle of each photo. */
  function setRatio(ratio: string) {
    const now = activeRatio(get());
    set({ ratio: ratio === 'original' ? null : ratio, ratioLock: true });
    // Choosing the one it already has must not move the frame back to the middle.
    if (now?.name === ratio || (ratio === 'original' && now?.row === ratio)) return;
    void edit((photo, recipe) => ({ crop: ratio === 'original' ? null : orWhole(largestCrop(photo, recipe, aspectOf(ratio)), recipe) }));
  }
  function swapRatio() {
    const now = activeRatio(get());
    if (!now || now.aspect === 1) return;
    set({ ratio: now.name.includes(':') ? turned(now.name) : null });
    void edit((photo, recipe) => ({ crop: orWhole(swapped(shownCrop(photo, recipe), photo, recipe), recipe) }));
  }
  const toggleRatioLock = () => set(({ ratioLock }) => ({ ratioLock: !ratioLock }));
  const turn = (direction: 1 | -1) => edit((_photo, recipe) => turnPatch(recipe, direction));
  const mirror = (axis: 'x' | 'y') => edit((_photo, recipe) => mirrorPatch(recipe, axis));

  function openShoot(id: string) {
    anchor = null;
    untouched = true;
    set((state) => settled({ ...state, view: 'library', rail: emptyRail, shoot: id, filter: 'all', least: 1, active: null, selected: [], zoom: 'fit' }, { ...state, shoot: null }));
  }

  // The parts with files of their own

  const work: Work = { store, api, notify, dismiss, fail, refresh, inTurn };
  const { announceExports, ...transfer } = createTransfer({ ...work, openShoot });

  // The window

  /** On this page, or on the one that was open last. */
  const openSettings = (page?: SettingsPage) => set({ dialog: 'settings', ...(page ? { settingsPage: page } : {}) });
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
  /** Shows the photos with this many stars and up. */
  function setLeast(least: number) { set((state) => settled({ ...state, least }, state)); }
  /** A filter set by hand is taken as it is: a photo that does not fit it leaves, also the one that was opened. */
  function setRail(change: Partial<Pick<Rail, 'selected' | 'marks' | 'stars'>>) {
    set((state) => {
      const came = railFor({ ...state, selected: left.selected, rail: emptyRail }), rail = { ...state.rail, ...change, opened: null };
      const words = ({ selected, marks, stars }: Rail) => JSON.stringify([selected || marks, stars]);
      return settled({ ...state, rail: { ...rail, own: words(rail) !== words(came) } }, state);
    });
  }
  /** Back to what came along from Library. */
  function resetRail() { set((state) => settled({ ...state, rail: railFor({ ...state, selected: left.selected, rail: emptyRail }) }, state)); }
  function setSort(sort: Sort) { set({ sort }); }

  function start() {
    const stop = api.onChange(() => void refresh().catch(fail('Could not read the library')));
    void refresh().catch(fail('Could not read the library'));
    void api.takeRecoveryNotice().then((restored) => {
      const show = { label: 'Show', onClick: () => void api.revealDamagedLibrary().catch(fail('Could not open the folder')) };
      if (restored) notify({ title: 'Library restored', description: 'It was damaged. The last changes may be missing.', tone: 'warning', action: show });
    }).catch(() => undefined);
    return stop;
  }

  return {
    start, refresh, select, go, open, showEdit, showLibrary, draft, cancelDraft, edit, holdKey, removePart, mark, copy, paste, reset, travel,
    setRatio, swapRatio, toggleRatioLock, turn, mirror, openShoot, setPrefs, openSettings, setTool, setFilter, setLeast, setRail, resetRail, setSort, fail, notify,
    ...transfer, ...createAuto({ ...work, edit }), ...createShoots({ ...work, travel }),
  };
}
