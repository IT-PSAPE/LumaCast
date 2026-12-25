import { followed, type Followed } from '../stage/crop-frame';
import { asArrived, cropAfter, sharedFolder, type ImportJob, type Mask, type Photo, type Recipe, type Shoot } from '@lumacast/photo-model';
import { emptyRail, type Filter, type Mark, type Rail, type Sort, type StarRule, type State, type Tool } from './store';

/** Remembers the last answer. One is enough: a view shows one shoot, one filter and one order at a time. */
function remembered<Args extends readonly unknown[], T>(read: (...args: Args) => T): (...args: Args) => T {
  let last: { args: Args; value: T } | null = null;
  return (...args) => {
    if (last && args.every((arg, index) => Object.is(arg, last!.args[index]))) return last.value;
    last = { args, value: read(...args) };
    return last.value;
  };
}

const fits: Record<Mark | 'all', (photo: Photo) => boolean> = {
  all: () => true,
  picks: (photo) => photo.flag === 'pick',
  unflagged: (photo) => photo.flag === null,
  rejects: (photo) => photo.flag === 'reject',
};

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const takenAt = (photo: Photo) => photo.capturedAt ?? photo.modifiedAt;
const byTime = (a: Photo, b: Photo) => takenAt(a).localeCompare(takenAt(b)) || names.compare(a.name, b.name);
const sorts: Record<Sort, (a: Photo, b: Photo) => number> = {
  time: byTime,
  name: (a, b) => names.compare(a.name, b.name),
  rating: (a, b) => b.rating - a.rating || byTime(a, b),
};

const readShoot = remembered((photos: State['photos'], order: State['order'], shoot: string | null, sort: Sort): Photo[] =>
  order.flatMap((id) => {
    const photo = photos.get(id);
    return photo && photo.shootId === shoot && !photo.missing ? [photo] : [];
  }).sort(sorts[sort]));
const hasStars = (rule: StarRule | null, { rating }: Photo) => !rule || (rule.how === 'least' ? rating >= rule.stars : rule.how === 'most' ? rating <= rule.stars : rating === rule.stars);
const readLibrary = remembered((all: Photo[], filter: Filter, least: number) => (filter === 'all' ? all : all.filter((photo) => (filter === 'starred' ? photo.rating >= least : fits[filter](photo)))));
const inRail = (rail: Rail, photo: Photo) => (rail.selected ? rail.chosen.includes(photo.id) : !rail.marks.length || rail.marks.some((mark) => fits[mark](photo))) && hasStars(rail.stars, photo);
const readRail = remembered((all: Photo[], rail: Rail) => all.filter((photo) => inRail(rail, photo) || (photo.id === rail.opened?.id && photo.flag === rail.opened.flag)));
const readCounts = remembered((all: Photo[]): Record<Mark | 'all', number> => ({
  all: all.length, picks: all.filter(fits.picks).length, unflagged: all.filter(fits.unflagged).length, rejects: all.filter(fits.rejects).length,
}));
const readShootCounts = remembered((photos: State['photos']): ReadonlyMap<string, ShootCount> => {
  const found = new Map<string, ShootCount>();
  for (const photo of photos.values()) {
    const count = found.get(photo.shootId) ?? { here: 0, missing: 0 };
    if (photo.missing) count.missing += 1;
    else count.here += 1;
    found.set(photo.shootId, count);
  }
  return found;
});
const readAway = remembered((photos: State['photos'], shoot: string | null): Away | null => {
  const all = [...photos.values()].filter(({ shootId }) => shootId === shoot);
  return all.length && all.every(({ missing }) => missing) ? { count: all.length, folder: sharedFolder(all.map(({ folder }) => folder)) } : null;
});
export interface Away { count: number; folder: string }
/** The open shoot when none of its originals can be found, as with a drive that is not connected. */
export const awayShoot = (state: State): Away | null => readAway(state.photos, state.shoot);

/** How far the import at work is, whoever started it. */
export const importProgress = ({ imports, importing }: State): Pick<ImportJob, 'done' | 'total' | 'copying'> | null => imports.find(({ running }) => running) ?? (importing ? NOT_YET : null);
const NOT_YET = { done: 0, total: 0 };

export interface ShootCount { here: number; missing: number }

/** Every photo of the open shoot, in the chosen order. */
export const shootPhotos = (state: State): Photo[] => readShoot(state.photos, state.order, state.shoot, state.sort);
export const libraryPhotos = (state: State): Photo[] => readLibrary(shootPhotos(state), state.filter, state.least);
/** The ones this view shows: in the grid, or in the rail. */
export const shownPhotos = (state: State): Photo[] => (state.view === 'edit' ? readRail(shootPhotos(state), state.rail) : libraryPhotos(state));

/** What comes along to Edit: the photos selected, else the picks, else everything but the rejects. Stars asked for in Library come along too. */
export function railFor(state: State): Rail {
  const chosen = state.selected.length > 1 ? state.selected : [], stars: StarRule | null = state.filter === 'starred' ? { how: 'least', stars: state.least } : null;
  // A filter set by hand holds until something else is selected.
  if (state.rail.own && sameIds(state.rail.chosen, chosen)) return state.rail;
  if (chosen.length) return { ...emptyRail, chosen, selected: true };
  const marks: Mark[] = shootPhotos(state).some((photo) => fits.picks(photo) && hasStars(stars, photo)) ? ['picks'] : ['picks', 'unflagged'];
  return { ...emptyRail, marks, stars };
}
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));
/** The photos a job is most likely meant for when several were chosen: selected here, or brought along to Edit. */
export function severalChosen(state: State): Photo[] {
  if (state.selected.length > 1) return targets(state);
  return state.view === 'edit' && state.rail.selected ? shownPhotos(state) : [];
}
export const counts = (state: State): Record<Mark | 'all', number> => readCounts(shootPhotos(state));
export const shootCounts = (state: State): ReadonlyMap<string, ShootCount> => readShootCounts(state.photos);
export const openShoot = (state: State): Shoot | undefined => state.shoots.find((shoot) => shoot.id === state.shoot);

/** For an <img>. It follows the edits, and a new RAW file's better picture once that is ready. */
export const thumbnail = (photo: Photo): string => window.lumaflux.thumbnailUrl(photo.id, photo.revision, Boolean(photo.measures));

export const activePhoto = (state: State): Photo | undefined => (state.active ? state.photos.get(state.active) : undefined);
/** The photos an action applies to. */
export const targets = (state: State): Photo[] => state.selected.flatMap((id) => state.photos.get(id) ?? []);

/** A recipe with a change laid over it. The crop follows turning and straightening as it does in the library. */
export function changed(photo: Photo, patch: Partial<Recipe>): Recipe {
  return { ...photo.recipe, ...patch, crop: cropAfter(patch, photo.recipe, photo) };
}

const shownRecipes = new WeakMap<Photo, { draft: Partial<Recipe>; recipe: Recipe }>();
/** The recipe on screen: what is saved, with any change that is still being made. */
export function shownRecipe(state: State, photo: Photo): Recipe {
  const draft = state.drafts[photo.id];
  if (!draft) return photo.recipe;
  const kept = shownRecipes.get(photo);
  if (kept?.draft === draft) return kept.recipe;
  const recipe = changed(photo, draft);
  shownRecipes.set(photo, { draft, recipe });
  return recipe;
}
export function activeRecipe(state: State): Recipe | undefined {
  const photo = activePhoto(state);
  return photo && shownRecipe(state, photo);
}

let ratio: { recipe: Recipe; own: readonly string[]; chosen: string | null; value: Followed } | null = null;
/** The ratio the open photo's frame follows. Kept, because everything that draws the frame asks for it. */
export function activeRatio(state: State): Followed | null {
  const photo = activePhoto(state), recipe = activeRecipe(state), { ratio: chosen, prefs: { ratios: own } } = state;
  if (!photo || !recipe) return null;
  if (ratio?.recipe !== recipe || ratio.own !== own || ratio.chosen !== chosen) ratio = { recipe, own, chosen, value: followed(recipe.crop, photo, recipe, own, chosen) };
  return ratio.value;
}

/** Which part of a mask the panel and the stage work on. */
export const partOf = ({ part }: State, mask: Mask): number => (part?.mask === mask.id ? Math.max(0, Math.min(mask.parts.length - 1, part.index)) : 0);

/** A mask without one of its parts. The first one left adds. */
export const withoutPart = (mask: Mask, index: number): Mask => ({ ...mask, parts: mask.parts.filter((_, at) => at !== index).map((part, at) => (at ? part : { ...part, op: 'add' })) });

/** Opens the repair or mask that a step brought back, so the next key is about it. */
export function openRestored(tool: Tool, before: Recipe | undefined, after: Recipe | undefined): Partial<Pick<State, 'mask' | 'part' | 'spot'>> {
  if (!before || !after || before === after) return {};
  if (tool === 'retouch') {
    const spot = after.spots.find(({ id }) => !before.spots.some((one) => one.id === id));
    return spot ? { spot: spot.id } : {};
  }
  if (tool !== 'masks') return {};
  for (const mask of after.masks) {
    const old = before.masks.find(({ id }) => id === mask.id);
    if (!old) return { mask: mask.id };
    if (mask.parts.length <= old.parts.length) continue;
    const index = mask.parts.findIndex(({ shape }) => !old.parts.some((part) => JSON.stringify(part.shape) === JSON.stringify(shape)));
    return { mask: mask.id, part: { mask: mask.id, index: Math.max(0, index) } };
  }
  return {};
}

/** The photo before any edit, framed as it is now. */
export function originalRecipe(photo: Photo, recipe: Recipe): Recipe {
  const { rotation, flipX, flipY, straighten, perspectiveX, perspectiveY, crop, lensProfile, lensProfileOn } = recipe;
  return { ...asArrived(photo), rotation, flipX, flipY, straighten, perspectiveX, perspectiveY, crop, lensProfile, lensProfileOn };
}

export const differs = (a: Recipe, b: Recipe, keys: readonly (keyof Recipe)[]): boolean =>
  keys.some((key) => a[key] !== b[key] && JSON.stringify(a[key]) !== JSON.stringify(b[key]));

const edited = new WeakMap<Photo, boolean>();
export function isEdited(photo: Photo): boolean {
  let value = edited.get(photo);
  if (value === undefined) {
    const start = asArrived(photo);
    value = differs(start, photo.recipe, Object.keys(start) as (keyof Recipe)[]);
    edited.set(photo, value);
  }
  return value;
}
