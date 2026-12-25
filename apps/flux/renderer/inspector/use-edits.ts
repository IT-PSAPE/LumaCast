import { asArrived, neutralGrading, neutralMixer, type Photo, type Recipe } from '@lumacast/photo-model';
import { useRef, useState } from 'react';
import { useSession } from '../state/context';
import { useFlux, useStore, type State } from '../state/store';
import { differs, shownRecipe, targets } from '../state/view';

const words = (value: unknown) => (typeof value === 'object' ? JSON.stringify(value) : value);

/** The value every selected photo has, or null when they differ. */
export function shared<Value>(state: State, read: (recipe: Recipe) => Value): Value | null {
  const photos = targets(state);
  if (!photos.length) return null;
  const first = read(shownRecipe(state, photos[0]!));
  if (photos.length === 1) return first;
  const same = words(first);
  return photos.every((photo) => words(read(shownRecipe(state, photo))) === same) ? first : null;
}

/** Reads and changes one value inside the recipe of every selected photo. `read` must not build new objects. */
export function useValue<Value>(read: (recipe: Recipe) => Value, write: (recipe: Recipe, value: Value) => Partial<Recipe>) {
  const session = useSession();
  return {
    value: useFlux((state) => shared(state, read)),
    subject: useFlux((state) => state.active ?? ''),
    onDraft: (next: Value) => session.draft((_photo, recipe) => write(recipe, next)),
    onCommit: (next: Value) => void session.edit((_photo, recipe) => write(recipe, next)),
    onCancel: session.cancelDraft,
  };
}
export const useField = <Key extends keyof Recipe>(key: Key) => useValue((recipe) => recipe[key], (_recipe, value: Recipe[Key]) => ({ [key]: value }));

export interface Range { min: number; max: number; step: number }
const tidy = (value: number, { min, max }: Range) => Math.max(min, Math.min(max, Number(value.toFixed(4))));
/** The values of the photos that are being shifted, as they were when the gesture began. */
export interface Shift { at: number; from: ReadonlyMap<string, number> }

/** Takes hold of values that differ. The slider stands at their average, so there is room both ways. */
export function startShift(state: State, read: (recipe: Recipe) => number, range: Range): Shift {
  const from = new Map(targets(state).map((photo) => [photo.id, read(shownRecipe(state, photo))]));
  const average = [...from.values()].reduce((sum, value) => sum + value, 0) / Math.max(1, from.size);
  return { from, at: tidy(Math.round(average / range.step) * range.step, range) };
}
/** Every photo moves by the same amount, as far as its own value can go. */
export const shiftBy = ({ from }: Shift, by: number, write: (recipe: Recipe, value: number) => Partial<Recipe>, range: Range) => (photo: Photo, recipe: Recipe): Partial<Recipe> | null => {
  const value = from.get(photo.id);
  return value === undefined ? null : write(recipe, tidy(value + by, range));
};

/** A number of every selected photo. While they agree it is set; when they differ, dragging shifts each of them and `onSet` makes them equal. */
export function useNumber(read: (recipe: Recipe) => number, write: (recipe: Recipe, value: number) => Partial<Recipe>, range: Range) {
  const session = useSession();
  const store = useStore();
  const single = useValue(read, write);
  // Held until the end: values that meet at a limit on the way are still being shifted.
  const held = useRef<Shift | null>(null);
  const [by, setBy] = useState<number | null>(null);
  const at = useFlux((state) => (single.value === null || by !== null ? held.current?.at ?? startShift(state, read, range).at : null));
  const hold = () => (held.current ??= single.value === null ? startShift(store.get(), read, range) : null);
  const end = () => { held.current = null; setBy(null); };
  return {
    ...single,
    value: by === null ? single.value : null,
    mixed: at === null ? undefined : { at, by },
    onDraft(next: number) {
      const shift = hold();
      if (!shift) { single.onDraft(next); return; }
      setBy(next - shift.at);
      session.draft(shiftBy(shift, next - shift.at, write, range));
    },
    onCommit(next: number) {
      const shift = hold();
      end();
      if (shift) void session.edit(shiftBy(shift, next - shift.at, write, range));
      else single.onCommit(next);
    },
    onCancel() { end(); single.onCancel(); },
    onSet: single.onCommit,
  };
}
export const useNumberField = <Key extends { [K in keyof Recipe]: Recipe[K] extends number ? K : never }[keyof Recipe]>(key: Key, range: Range) => useNumber((recipe) => recipe[key], (_recipe, value) => ({ [key]: value }), range);

/** Whether any selected photo has a change in these fields, and a way to take it back. */
export function useSection(keys: readonly (keyof Recipe)[]) {
  const session = useSession();
  const changed = useFlux((state) => targets(state).some((photo) => differs(asArrived(photo), shownRecipe(state, photo), keys)));
  const reset = () => void session.edit((photo) => { const start = asArrived(photo); return Object.fromEntries(keys.map((key) => [key, start[key]])); });
  return { changed, reset };
}

/** Settings that do nothing are stored as nothing, so the photo does not count as edited. */
export const orNull = {
  mixer: (value: NonNullable<Recipe['mixer']>) => (words(value) === words(neutralMixer()) ? null : value),
  grading: (value: NonNullable<Recipe['grading']>) => (Object.values(value).every((part) => (typeof part === 'number' ? !part : !part.saturation && !part.luminance)) ? null : value),
  curves: (value: NonNullable<Recipe['curves']>) => (Object.values(value).every((curve) => curve === null) ? null : value),
};
export const mixerOf = (recipe: Recipe) => recipe.mixer ?? neutralMixer();
export const gradingOf = (recipe: Recipe) => recipe.grading ?? neutralGrading();
