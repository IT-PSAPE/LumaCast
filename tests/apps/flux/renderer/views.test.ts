import type { Photo } from '@lumacast/photo-model';
import { expect, it } from 'vitest';
import { likelyScope, scopePhotos } from '../../../../apps/flux/renderer/dialogs/scope';
import { railWords } from '../../../../apps/flux/renderer/photos/Rail';
import { shownPhotos } from '../../../../apps/flux/renderer/state/view';
import { openWindow, photo } from './library';

const letters = 'abcdefgh';
/** Eight photos, a to h, with these marks. */
async function open(marks: Record<string, Partial<Photo>> = {}) {
  const flux = await openWindow([...letters].map((id) => photo(id, marks[id])));
  const choose = (ids: string) => [...ids].forEach((id, at) => flux.session.select(id, at ? { metaKey: true } : {}));
  return { ...flux, choose, shown: () => shownPhotos(flux.store.get()).map(({ id }) => id).join(''), selected: () => [...flux.store.get().selected].sort().join(''), active: () => flux.store.get().active };
}
const pick = { flag: 'pick' } as const, reject = { flag: 'reject' } as const;

it('brings the picks along to Edit', async () => {
  const { session, shown, active } = await open({ a: pick, c: pick, d: pick, f: pick, h: pick, b: reject });
  session.select('c');
  session.showEdit();
  expect([shown(), active()]).toEqual(['acdfh', 'c']);
});

it('brings the selected photos along, before any picks, and edits only the open one', async () => {
  const { session, choose, shown, selected, active, store } = await open({ a: pick, b: pick });
  choose('ceg');
  session.showEdit();
  expect([shown(), active(), selected()]).toEqual(['ceg', 'g', 'g']);
  // An export from here is for the photos that came along.
  expect(likelyScope(store.get())).toBe('selected');
  expect(scopePhotos(store.get(), 'selected').map(({ id }) => id).join('')).toBe('ceg');
});

it('brings everything but the rejects when nothing is picked', async () => {
  const { session, shown } = await open({ b: reject });
  session.showEdit();
  expect(shown()).toBe('acdefgh');
});

it('has the photo that was opened in the rail, whatever its flag', async () => {
  const { session, shown, active } = await open({ a: pick, b: reject, e: pick });
  session.showEdit('b');
  expect([shown(), active()]).toEqual(['abe', 'b']);
  session.showLibrary();
  session.showEdit('d');
  expect([shown(), active()]).toEqual(['ade', 'd']);
  // Once its flag says otherwise, it is one of the others.
  await session.mark({ flag: 'reject' });
  expect([shown(), active()]).toEqual(['ae', 'e']);
});

it('lets a rejected photo leave the picks and opens the next one', async () => {
  const { session, shown, active, saved } = await open({ a: pick, c: pick, e: pick });
  session.showEdit('c');
  await session.mark({ flag: 'reject' }, { advance: true });
  expect([shown(), active(), saved('c').flag]).toEqual(['ae', 'e', 'reject']);
  await session.mark({ flag: 'reject' }, { advance: true });
  expect([shown(), active()]).toEqual(['a', 'a']);
});

it('brings the star filter along', async () => {
  const { session, shown } = await open({ a: { rating: 4 }, b: { rating: 5, ...reject }, c: { rating: 2, ...pick }, d: { rating: 5 } });
  session.setFilter('starred');
  expect(shown()).toBe('abcd');
  session.setLeast(4);
  expect(shown()).toBe('abd');
  // The only pick has fewer stars, so it is not what these are about.
  session.showEdit('a');
  expect(shown()).toBe('ad');
});

it('returns to the same place with the same selection', async () => {
  const { session, choose, shown, selected, active } = await open({ b: reject });
  choose('ceg');
  session.showEdit();
  session.go(-1);
  session.showLibrary();
  expect([shown(), selected(), active()]).toEqual([letters, 'ceg', 'e']);
  // One photo: the one that was worked on last is the one that is open.
  session.select('c');
  session.showEdit();
  session.go(1);
  session.showLibrary();
  expect([selected(), active()]).toEqual(['d', 'd']);
});

it('finds its photo again when the one from Edit is not in this list', async () => {
  const { session, shown, active } = await open({ a: pick, b: pick });
  session.setFilter('unflagged');
  session.select('d');
  session.showEdit();
  expect(shown()).toBe('abd');
  session.select('a');
  session.showLibrary();
  expect([shown(), active()]).toEqual(['cdefgh', 'd']);
});

it('keeps a filter set by hand until something else is chosen', async () => {
  const { session, store, choose, shown, active } = await open({ a: pick, b: reject, c: pick });
  session.showEdit('a');
  session.setRail({ marks: ['rejects'] });
  expect([shown(), active(), store.get().rail.own]).toEqual(['b', 'b', true]);
  session.showLibrary();
  session.showEdit();
  expect(shown()).toBe('b');
  session.showLibrary();
  choose('fg');
  session.showEdit();
  expect(shown()).toBe('fg');
  // The selection narrows by stars, and the marks take over from it.
  session.setRail({ stars: { how: 'exactly', stars: 3 } });
  expect(shown()).toBe('');
  session.setRail({ stars: null, selected: false, marks: ['picks', 'rejects'] });
  expect(shown()).toBe('abc');
  // What it came with is not a filter of one's own.
  session.setRail({ selected: true });
  expect([shown(), store.get().rail.own]).toEqual(['fg', false]);
  session.setRail({ selected: false, marks: ['rejects'] });
  session.resetRail();
  expect([shown(), store.get().rail.own]).toEqual(['fg', false]);
});

it('shows a photo again when its reject is undone', async () => {
  const { session, shown, active } = await openForUndo();
  await session.mark({ flag: 'reject' }, { advance: true });
  expect([shown(), active()]).toEqual(['c', 'c']);
  await session.travel('undo');
  expect([shown(), active()]).toEqual(['ac', 'a']);
});
async function openForUndo() {
  const photos = [photo('a', pick), photo('b'), photo('c', pick)];
  let back = () => {};
  const flux = await openWindow(photos, { undo: () => { back(); return { ids: ['a'], label: 'Reject' }; } });
  back = () => flux.change('a', { flag: 'pick' });
  flux.session.showEdit('a');
  return { ...flux, shown: () => shownPhotos(flux.store.get()).map(({ id }) => id).join(''), active: () => flux.store.get().active };
}

it('opens another shoot in Library', async () => {
  const { session, store } = await openWindow([photo('a', pick), photo('b', { shootId: 'two' })]);
  session.openShoot('one');
  session.showEdit();
  session.openShoot('two');
  expect(store.get()).toMatchObject({ view: 'library', active: 'b', filter: 'all' });
  expect(store.get().rail.chosen).toEqual([]);
});

it('says everything that narrows the rail', () => {
  const words = (marks: Parameters<typeof railWords>[0]['marks'], stars: Parameters<typeof railWords>[0]['stars'] = null, selected = false) => railWords({ marks, stars, selected });
  expect(words(['picks'], { how: 'least', stars: 3 })).toBe('Picks, 3 stars and up');
  expect(words(['picks', 'unflagged'])).toBe('No rejects');
  expect(words(['picks', 'unflagged', 'rejects'])).toBe('All');
  expect(words([], { how: 'exactly', stars: 0 })).toBe('All, no stars');
  expect(words([], { how: 'most', stars: 1 }, true)).toBe('Selected, up to 1 star');
});
