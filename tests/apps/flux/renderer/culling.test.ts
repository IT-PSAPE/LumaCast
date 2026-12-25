import { expect, it } from 'vitest';
import { scopePhotos, likelyScope } from '../../../../apps/flux/renderer/dialogs/scope';
import { shownPhotos } from '../../../../apps/flux/renderer/state/view';
import { openWindow, photo } from './library';

const ids = (photos: readonly { id: string }[]) => photos.map(({ id }) => id).join('');

it('shows a photo under the filter it was marked for, and leaves missing ones out', async () => {
  const { session, store } = await openWindow([photo('a', { flag: 'pick' }), photo('b', { flag: 'reject' }), photo('c'), photo('d', { flag: 'pick', missing: true })]);
  expect(ids(shownPhotos(store.get()))).toBe('abc');
  for (const [filter, shown] of [['picks', 'a'], ['rejects', 'b'], ['unflagged', 'c']] as const) {
    session.setFilter(filter);
    expect(ids(shownPhotos(store.get()))).toBe(shown);
    expect(store.get().active).toBe(shown);
  }
});

it('goes to the next photo when marking takes the open one out of the list', async () => {
  const { session, store } = await openWindow([photo('a'), photo('b'), photo('c')]);
  session.setPrefs({ advance: false });
  session.setFilter('unflagged');
  session.select('b');
  await session.mark({ flag: 'reject' });
  expect(store.get().active).toBe('c');
  await session.mark({ flag: 'reject' });
  expect(store.get().active).toBe('a');
  await session.mark({ flag: 'pick' });
  expect(store.get()).toMatchObject({ active: null, selected: [] });
});

it('marks the photo that was open, then moves on', async () => {
  const { session, store, saved } = await openWindow([photo('a'), photo('b')]);
  await session.mark({ flag: 'pick' }, { advance: true });
  expect([saved('a').flag, saved('b').flag, store.get().active]).toEqual(['pick', null, 'b']);
  // The last one stays where it is.
  await session.mark({ flag: 'pick' }, { advance: true });
  expect([saved('b').flag, store.get().active]).toEqual(['pick', 'b']);
});

it('does not start in a shoot whose photos are all missing', async () => {
  const { store } = await openWindow([photo('a'), photo('b', { shootId: 'two', missing: true })]);
  expect(store.get()).toMatchObject({ shoot: 'one', active: 'a' });
});

it('never exports rejects with "All", and offers what was most likely meant', async () => {
  const { session, store } = await openWindow([photo('a'), photo('b', { flag: 'reject' }), photo('c', { flag: 'pick' })]);
  expect(likelyScope(store.get())).toBe('picks');
  expect(ids(scopePhotos(store.get(), 'all'))).toBe('ac');
  session.select('b', { shiftKey: true });
  expect(likelyScope(store.get())).toBe('selected');
  expect(ids(scopePhotos(store.get(), 'selected'))).toBe('ab');
});
