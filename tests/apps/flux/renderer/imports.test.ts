import type { ImportJob } from '@lumacast/photo-model';
import { expect, it, vi } from 'vitest';
import { awayShoot, importProgress } from '../../../../apps/flux/renderer/state/view';
import { openWindow, photo } from './library';

const job = (change: Partial<ImportJob> = {}): ImportJob => ({ id: 'i', shootId: 'one', folder: '/card', done: 199, total: 300, running: false, ...change });

it('shows an import that goes on by itself, and goes on with a stopped one without leaving the open shoot', async () => {
  const answer = { shootId: 'two', imported: ['b'], found: [], already: [], errors: [] };
  const goOn = vi.fn(() => answer);
  const { session, store, sent } = await openWindow([photo('a'), photo('b', { shootId: 'two' })], { continue_import: goOn, forget_import: () => undefined });
  store.set({ imports: [job()] });
  expect(importProgress(store.get())).toBeNull();
  store.set({ imports: [job({ running: true })] });
  expect(importProgress(store.get())).toMatchObject({ done: 199, total: 300 });
  session.openShoot('one');
  session.continueImport('i');
  await vi.waitFor(() => expect(store.get().importing).toBe(false));
  expect(goOn).toHaveBeenCalledWith({ id: 'i' });
  expect(store.get().shoot).toBe('one');
  session.forgetImport('i');
  expect(sent('forget_import')).toEqual([{ id: 'i' }]);
});

it('knows a shoot that is out of reach from an empty one', async () => {
  const lost = { missing: true, folder: '/drive/day' };
  const { session, store, change } = await openWindow([photo('a', lost), photo('b', { ...lost, folder: '/drive/night' })]);
  expect(awayShoot(store.get())).toEqual({ count: 2, folder: '/drive' });
  // One photo is enough to show the shoot.
  change('a', { missing: false });
  await session.refresh();
  expect(awayShoot(store.get())).toBeNull();
});

it('says so when photos join a shoot that was here before', async () => {
  const { session, store, notices } = await openWindow([photo('a'), photo('b', { shootId: 'gala' })], {
    import_photos: () => ({ shootId: 'gala', imported: ['b'], found: [], already: [], errors: [], joined: 'Gala' }),
  });
  session.openShoot('one');
  await session.importPaths(['/card']);
  expect(store.get().shoot).toBe('gala');
  expect(notices).toEqual([{ id: 'import', title: '1 photo added to Gala', tone: 'success' }]);
});
