import { startingRecipe, type Recipe } from '@lumacast/photo-model';
import { expect, it } from 'vitest';
import { newMask } from '../../../../apps/flux/renderer/inspector/masks';
import { readNumber } from '../../../../apps/flux/renderer/inspector/number';
import { shared, shiftBy, startShift } from '../../../../apps/flux/renderer/inspector/use-edits';
import { activeRecipe, shownRecipe } from '../../../../apps/flux/renderer/state/view';
import { openWindow, photo } from './library';

it('shows a change at once and saves it once, when the slider is let go', async () => {
  const { session, store, sent, saved } = await openWindow([photo('a')]);
  session.draft({ exposure: 0.5 });
  session.draft({ exposure: 1 });
  expect(activeRecipe(store.get())?.exposure).toBe(1);
  expect(sent('apply_batch_edits')).toHaveLength(0);
  await session.edit({ exposure: 1.2 });
  expect(sent('apply_batch_edits')).toHaveLength(1);
  expect(saved('a').recipe.exposure).toBe(1.2);
  expect(store.get().drafts).toEqual({});
});

it('takes a cancelled change back without saving anything', async () => {
  const { session, store, sent } = await openWindow([photo('a')]);
  session.draft({ exposure: 1 });
  session.cancelDraft();
  expect(activeRecipe(store.get())?.exposure).toBe(0);
  expect(sent('apply_batch_edits')).toHaveLength(0);
});

it('changes one setting on every selected photo, in one step, and leaves their other settings', async () => {
  const warm = photo('b'); warm.recipe = { ...warm.recipe, temperature: 20, exposure: -1 };
  const { session, sent, saved } = await openWindow([photo('a'), warm, photo('c')]);
  session.select('b', { shiftKey: true });
  await session.edit({ exposure: 0.4 });
  expect(sent('apply_batch_edits')).toHaveLength(1);
  expect([saved('a'), saved('b'), saved('c')].map(({ recipe }) => [recipe.exposure, recipe.temperature])).toEqual([[0.4, 0], [0.4, 20], [0, 0]]);
});

it('reads one value when the selected photos agree, and none when they differ', async () => {
  const bright = photo('b'); bright.recipe = { ...bright.recipe, exposure: 1, contrast: 10 };
  const other = photo('a'); other.recipe = { ...other.recipe, contrast: 10 };
  const { session, store } = await openWindow([other, bright]);
  session.select('b', { shiftKey: true });
  expect(shared(store.get(), ({ contrast }) => contrast)).toBe(10);
  expect(shared(store.get(), ({ exposure }) => exposure)).toBeNull();
  session.draft({ exposure: 0.5 });
  expect(shared(store.get(), ({ exposure }) => exposure)).toBe(0.5);
});

it('keeps what someone else changed in the meantime', async () => {
  const { session, saved, change, notices } = await openWindow([photo('a')]);
  change('a', { revision: 5, recipe: { ...saved('a').recipe, contrast: 30 } });
  await session.edit({ exposure: 1 });
  expect(saved('a').recipe).toMatchObject({ exposure: 1, contrast: 30 });
  expect(notices).toEqual([]);
});

it('goes back to the saved picture when a change cannot be saved, without showing a code', async () => {
  const { session, store, notices } = await openWindow([photo('a')], { apply_batch_edits: () => { throw new Error('CONFLICT: a.jpg is at revision 3, not 0.'); } });
  await session.edit({ exposure: 1 });
  expect(activeRecipe(store.get())?.exposure).toBe(0);
  expect(notices).toEqual([expect.objectContaining({ title: 'Could not save this change', description: 'The photo was changed at the same time. Try again.' })]);
});

it('says when no white was found, and only then', async () => {
  let found = { temperature: 0, tint: 0 };
  const { session, saved, notices } = await openWindow([photo('a')], { suggest_white_balance: () => found });
  await session.autoBalance();
  expect(notices.map(({ title }) => title)).toEqual(['No clear white found, use the picker']);
  found = { temperature: -12, tint: 3 };
  await session.autoBalance();
  expect(notices).toHaveLength(1);
  expect(saved('a').recipe.temperature).toBe(-12);
});

const light = { min: -5, max: 5, step: 0.01 }, exposure = ({ exposure: value }: Recipe) => value, setExposure = (_recipe: Recipe, value: number) => ({ exposure: value });
const lit = (id: string, value: number) => { const one = photo(id); return { ...one, recipe: { ...one.recipe, exposure: value } }; };

it('shifts photos that differ by the same amount, each as far as it goes, in one step', async () => {
  const { session, store, saved, sent } = await openWindow([lit('a', -1), lit('b', 0.5), lit('c', 4.8)]);
  store.set({ selected: ['a', 'b', 'c'] });
  const shift = startShift(store.get(), exposure, light);
  expect(shift.at).toBeCloseTo(1.43);
  // Each step of a drag counts from where the photos were at its start.
  for (const by of [0.1, 0.3]) session.draft(shiftBy(shift, by, setExposure, light));
  expect(shownRecipe(store.get(), saved('a')).exposure).toBeCloseTo(-0.7);
  await session.edit(shiftBy(shift, 0.4, setExposure, light));
  expect(sent('apply_batch_edits')).toHaveLength(1);
  expect(['a', 'b', 'c'].map((id) => saved(id).recipe.exposure)).toEqual([-0.6, 0.9, 5]);
});

it('reads numbers the way people type them', () => {
  expect(['+0,5', '−3', ' 12% ', '1.5°', '.4'].map(readNumber)).toEqual([0.5, -3, 12, 1.5, 0.4]);
  expect(['', 'Mixed', '1-2', '-'].map(readNumber)).toEqual([null, null, null, null]);
});

it('takes one part out of a mask and never the last', async () => {
  const shape = (at: number) => ({ type: 'linear' as const, from: [0, 0] as [number, number], to: [0, at] as [number, number] });
  const first = newMask(shape(0.1), []), mask = { ...first, parts: [...first.parts, { op: 'subtract' as const, on: true, shape: shape(0.2) }] };
  const { session, store, saved } = await openWindow([photo('a', { recipe: { ...startingRecipe(false), masks: [mask] } })]);
  store.set({ mask: mask.id, part: { mask: mask.id, index: 1 } });
  session.removePart(mask.id, 0);
  await session.edit({});
  // What is left adds, or there would be no area.
  expect(saved('a').recipe.masks[0]!.parts).toEqual([{ op: 'add', on: true, shape: shape(0.2) }]);
  expect(store.get().part?.index).toBe(0);
  session.removePart(mask.id, 0);
  await session.edit({});
  expect(saved('a').recipe.masks[0]!.parts).toHaveLength(1);
});
