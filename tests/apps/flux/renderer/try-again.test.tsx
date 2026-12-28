// @vitest-environment jsdom
// What a person can do when something did not work.
import type {} from '../../../../apps/flux/renderer/env';
import type { ExportJob } from '@lumacast/photo-model';
import { OverlayStackProvider, TooltipProvider } from '@lumacast/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { StatusBar } from '../../../../apps/flux/renderer/shell/StatusBar';
import { SessionContext } from '../../../../apps/flux/renderer/state/context';
import { StoreContext } from '../../../../apps/flux/renderer/state/store';
import { openWindow, photo } from './library';

vi.mock('../../../../apps/flux/renderer/assistant', () => ({ AssistantButton: () => null }));
afterEach(cleanup);

it('saves a change that failed when asked to again, on the photos it was made for', async () => {
  let full = true;
  // The library itself, behind a disk without room.
  const library = await openWindow([photo('a'), photo('b')]);
  const onDisk = (name: string) => (args: never) => {
    if (full) throw new Error('ENOSPC: no space left on device');
    return library.command(name, args);
  };
  const { session, notices, store } = await openWindow([], { get_app_delta: () => library.command('get_app_delta'), apply_batch_edits: onDisk('apply_batch_edits'), update_photos_metadata: onDisk('update_photos_metadata') });
  const { saved } = library;
  await session.edit({ exposure: 1 });
  await session.mark({ rating: 4 });
  expect(notices.map(({ title, description, action }) => [title, description, action?.label])).toEqual(Array(2).fill(['Could not save this change', 'The disk is full.', 'Try again']));
  expect(saved('a')).toMatchObject({ rating: 0, recipe: { exposure: 0 } });
  // Another photo is open by the time there is room.
  session.select('b');
  full = false;
  for (const { action } of notices.splice(0)) action!.onClick();
  await vi.waitFor(() => expect(saved('a')).toMatchObject({ rating: 4, recipe: { exposure: 1 } }));
  expect(saved('b')).toMatchObject({ rating: 0, recipe: { exposure: 0 } });
  await vi.waitFor(() => expect(store.get().drafts).toEqual({}));
  expect(notices).toEqual([]);
});

it('leaves alone what was changed after a change that failed', async () => {
  let full = true;
  const library = await openWindow([photo('a'), photo('b')]);
  const onDisk = (name: string) => (args: never) => {
    if (full) throw new Error('ENOSPC');
    return library.command(name, args);
  };
  const { session, notices } = await openWindow([], { get_app_delta: () => library.command('get_app_delta'), apply_batch_edits: onDisk('apply_batch_edits'), update_photos_metadata: onDisk('update_photos_metadata') });
  await session.edit({ exposure: 1 }, ['a', 'b']);
  await session.mark({ rating: 2 });
  full = false;
  const [exposure, rating] = notices.splice(0);
  await session.edit({ exposure: 2 }, ['a']);
  await session.mark({ rating: 5 });
  exposure!.action!.onClick();
  await vi.waitFor(() => expect(library.saved('b').recipe.exposure).toBe(1));
  rating!.action!.onClick();
  expect(notices).toMatchObject([{ title: 'There is a newer change' }]);
  expect(library.saved('a')).toMatchObject({ rating: 5, recipe: { exposure: 2 } });
});

it('leaves alone a newer change that was still being saved, and one that Auto made', async () => {
  let fails = 1;
  const library = await openWindow([photo('a'), photo('b')]);
  const onDisk = (name: string) => async (args: never) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (fails > 0 && fails--) throw new Error('ENOSPC');
    return library.command(name, args);
  };
  const { session, notices } = await openWindow([], { get_app_delta: () => library.command('get_app_delta'), apply_batch_edits: onDisk('apply_batch_edits'), update_photos_metadata: onDisk('update_photos_metadata') });
  // An edit is sent twice before it counts as failed.
  fails = 2;
  await Promise.all([session.edit({ exposure: 1 }), session.edit({ exposure: 2 })]);
  notices.shift()!.action!.onClick();
  fails = 1;
  await Promise.all([session.mark({ rating: 1 }), session.mark({ rating: 3 })]);
  expect(notices.map(({ title }) => title)).toEqual(['There is a newer change', 'Could not save this change']);
  notices.pop()!.action!.onClick();
  fails = 2;
  await session.edit({ contrast: 10 });
  library.change('a', { revision: 9, recipe: { ...library.saved('a').recipe, contrast: 40 } });
  await session.refresh();
  notices.pop()!.action!.onClick();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(library.saved('a')).toMatchObject({ rating: 3, recipe: { exposure: 2, contrast: 40 } });
});

const job = (change: Partial<ExportJob>): ExportJob => ({ id: 'one', status: 'running', total: 3, done: 0, outputs: [], errors: [], createdAt: '2026-05-01', ...change });

it('keeps what an export left out in the status bar until it is tried again or put away', async () => {
  const retry = vi.fn(async (): Promise<ExportJob> => { throw new Error("ENOENT: no such file or directory, realpath '/x'"); });
  let jobs: ExportJob[] = [], version = 1;
  const library = await openWindow([photo('a')]);
  const { session, store, notices } = await openWindow([], { retry_export: retry, get_app_delta: async () => ({ ...(await library.command('get_app_delta')) as object, jobs, version: ++version }) });
  render(<OverlayStackProvider><TooltipProvider><StoreContext.Provider value={store}><SessionContext.Provider value={session}><StatusBar /></SessionContext.Provider></StoreContext.Provider></TooltipProvider></OverlayStackProvider>);
  const read = (...now: ExportJob[]) => act(async () => { jobs = now; await session.refresh(); });
  const failed = (id: string, count: number) => job({ id, status: 'completed', done: 3, canRetry: true, errors: Array.from({ length: count }, (_, i) => ({ id: `${i}`, message: `${i}.jpg: the original is not where it was` })) });
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  // Two went wrong, one after the other. The newer one is on top.
  await read(failed('one', 2));
  await read(failed('two', 1), failed('one', 2));
  expect(screen.getByText(/1 photo not exported/).closest('[title]')?.getAttribute('title')).toBe('0.jpg: The original is not where it was.');
  await press('Close');
  expect(screen.getByText(/2 photos not exported/)).not.toBeNull();
  notices.length = 0;
  await press('Try again');
  expect(retry).toHaveBeenCalledWith({ id: 'one' });
  // The drive is still away: it says so, and the offer stays.
  expect(notices).toMatchObject([{ title: 'Could not export', description: 'The folder can’t be reached. Connect the drive and try again.' }]);
  expect(screen.queryByText(/2 photos not exported/)).not.toBeNull();
  notices.length = 0;
  // It fails again before the window hears that it began.
  retry.mockImplementation(async () => {
    const { canRetry: _, ...old } = failed('one', 2);
    jobs = [failed('three', 2), old];
    return job({ id: 'three' });
  });
  await press('Try again');
  expect(notices).toMatchObject([{ title: '2 photos could not be exported' }]);
  await press('Close');
  expect(screen.queryByText(/not exported/)).toBeNull();
});
