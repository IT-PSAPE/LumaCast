import { asArrived, cropAfter, type Mask, type Photo, type Recipe, type Shoot } from '@lumacast/photo-model';
import type { Filter, Sort, State } from './store';

/** Remembers the last answer. One is enough: the window shows one shoot, one filter and one order at a time. */
function remembered<Args extends readonly unknown[], T>(read: (...args: Args) => T): (...args: Args) => T {
  let last: { args: Args; value: T } | null = null;
  return (...args) => {
    if (last && args.every((arg, index) => Object.is(arg, last!.args[index]))) return last.value;
    last = { args, value: read(...args) };
    return last.value;
  };
}

const fits: Record<Filter, (photo: Photo) => boolean> = {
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
const readShown = remembered((all: Photo[], filter: Filter) => (filter === 'all' ? all : all.filter(fits[filter])));
const readCounts = remembered((all: Photo[]): Record<Filter, number> => ({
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
export interface ShootCount { here: number; missing: number }

/** Every photo of the open shoot, in the chosen order. */
export const shootPhotos = (state: State): Photo[] => readShoot(state.photos, state.order, state.shoot, state.sort);
/** The ones the filter lets through. */
export const shownPhotos = (state: State): Photo[] => readShown(shootPhotos(state), state.filter);
export const counts = (state: State): Record<Filter, number> => readCounts(shootPhotos(state));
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

/** Which part of a mask the panel and the stage work on. */
export const partOf = ({ part }: State, mask: Mask): number => (part?.mask === mask.id ? Math.max(0, Math.min(mask.parts.length - 1, part.index)) : 0);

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
