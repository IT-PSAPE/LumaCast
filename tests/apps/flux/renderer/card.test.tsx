// @vitest-environment jsdom
// Photos from a memory card: the question before the copy, and what the status bar says of it.
import type { AutoJob, ImportJob } from '@lumacast/photo-model';
import { OverlayStackProvider, TooltipProvider } from '@lumacast/ui';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DesktopAPI } from '../../../../apps/flux/shared/desktop-api';
import type { ImportAnswer } from '../../../../apps/flux/shared/photo-command';
import { CardDialog } from '../../../../apps/flux/renderer/dialogs/CardDialog';
import { StatusBar } from '../../../../apps/flux/renderer/shell/StatusBar';
import { cardNote } from '../../../../apps/flux/renderer/state/card';
import { SessionContext } from '../../../../apps/flux/renderer/state/context';
import { StoreContext, useFlux } from '../../../../apps/flux/renderer/state/store';
import { openWindow, photo } from './library';

vi.mock('../../../../apps/flux/renderer/assistant', () => ({ AssistantButton: () => null }));

const PICTURES = '/home/me/Pictures/LumaFlux';
const answer = (change: Partial<ImportAnswer> = {}): ImportAnswer => ({ shootId: 'one', imported: ['a'], found: [], already: [], errors: [], ...change });
const job = (change: Partial<ImportJob> = {}): ImportJob => ({ id: 'i', shootId: 'one', folder: '/card', done: 12, total: 79, running: true, copying: true, ...change });

beforeEach(() => {
  const overlay = document.createElement('div');
  overlay.id = 'overlay-root';
  document.body.append(overlay);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.getAnimations ??= () => [];
});
afterEach(() => { cleanup(); document.getElementById('overlay-root')?.remove(); vi.unstubAllGlobals(); });

function Shown() {
  const card = useFlux((state) => (state.dialog === 'card' ? state.card : null));
  return <>{card ? <CardDialog card={card} onClose={() => undefined} /> : null}<StatusBar /></>;
}
async function show(answers: Parameters<typeof openWindow>[1]) {
  const window = await openWindow([photo('a')], { look_at_import: () => ({ card: true, photos: 79, copyFolder: PICTURES }), set_copy_folder: ({ directory }: { directory: string }) => directory, ...answers });
  render(<OverlayStackProvider><TooltipProvider><StoreContext.Provider value={window.store}><SessionContext.Provider value={window.session}><Shown /></SessionContext.Provider></StoreContext.Provider></TooltipProvider></OverlayStackProvider>);
  return window;
}

it('asks before it copies a card, and says that the card can be emptied', async () => {
  const { session, sent } = await show({ import_photos: () => answer({ copied: 79, notCopied: 0, otherFiles: 0 }) });
  void session.importPaths(['/card'], 'one');
  expect(await screen.findByText('79 photos will be copied to')).toBeTruthy();
  expect(screen.getByText('Pictures/LumaFlux')).toBeTruthy();
  expect(sent('import_photos')).toEqual([]);
  // Enter imports.
  const start = screen.getByRole('button', { name: 'Import' });
  await waitFor(() => expect(document.activeElement).toBe(start));
  fireEvent.click(start);
  expect(await screen.findByText('79 photos copied. The card can be emptied.')).toBeTruthy();
  expect(sent('import_photos')).toEqual([{ paths: ['/card'], shootId: 'one' }]);
  expect(sent('set_copy_folder')).toEqual([]);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText(/can be emptied/)).toBeNull();
});

it('copies to another folder, and stays open when that one cannot be used', async () => {
  let gone = true;
  const { session, sent } = await show({
    import_photos: () => answer({ copied: 1, notCopied: 0, otherFiles: 0 }),
    set_copy_folder: () => { if (gone) throw new Error('INVALID_DIRECTORY'); return '/work/cards'; },
  });
  vi.stubGlobal('lumaflux', { chooseDirectory: async () => '/work/cards' } as Partial<DesktopAPI>);
  void session.importPaths(['/card']);
  fireEvent.click(await screen.findByRole('button', { name: 'Change the folder' }));
  await screen.findByText('work/cards');
  const start = screen.getByRole('button', { name: 'Import' });
  expect(document.activeElement).toBe(start);
  fireEvent.click(start);
  expect(await screen.findByText('This folder is gone. Choose another.')).toBeTruthy();
  expect(sent('import_photos')).toEqual([]);
  gone = false;
  fireEvent.click(start);
  await waitFor(() => expect(sent('import_photos')).toHaveLength(1));
  expect(sent('set_copy_folder').at(-1)).toEqual({ directory: '/work/cards' });
});

it('imports a folder on a disk at once', async () => {
  const { session, store, sent } = await show({ look_at_import: () => ({ card: false, photos: 0, copyFolder: PICTURES }), import_photos: () => answer() });
  await session.importPaths(['/shoot']);
  expect(sent('import_photos')).toHaveLength(1);
  expect(store.get().dialog).toBeNull();
  expect(store.get().cardNote).toBeNull();
});

it('names the work in the status bar', async () => {
  const { store } = await show({});
  const says = async (text: string) => expect(await screen.findByText(text)).toBeTruthy();
  store.set({ imports: [job()] });
  await says('Copying 12 of 79');
  store.set({ imports: [job({ copying: undefined })] });
  await says('Importing 12 of 79');
  store.set({ imports: [job({ running: false })] });
  await says('Copying stopped at 12 of 79');
  expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
  store.set({ imports: [job({ running: false, diskFull: true })] });
  await says('Disk full, copying stopped at 12 of 79');
  const auto: AutoJob = { id: 'x', status: 'running', phase: 'choosing', measured: 12, total: 79, done: 0, picked: 0, rejected: 0, edited: 0, skipped: 0, failed: 0 } as AutoJob;
  store.set({ imports: [], auto });
  await says('Choosing picks 12 of 79');
  store.set({ auto: { ...auto, phase: 'editing', measured: 79, done: 3 } });
  await says('Auto 3 of 79');
});

it('calls a card safe to empty only when nothing is left on it', () => {
  const text = (change: Partial<ImportAnswer>) => cardNote(answer({ ...(change.copied === undefined ? {} : { notCopied: 0, otherFiles: 0 }), ...change }));
  expect(text({})).toBeNull();
  expect(text({ copied: 79 })).toEqual({ text: '79 photos copied. The card can be emptied.', safe: true });
  expect(text({ copied: 0, imported: [], already: ['a'] })).toEqual({ text: 'These photos are already here. The card can be emptied.', safe: true });
  expect(text({ copied: 72, already: ['a', 'b'] })?.text).toBe('72 photos copied, 2 were already here. The card can be emptied.');
  expect(text({ copied: 76, notCopied: 3 })).toEqual({ text: '76 photos copied. 3 others are still only on the card.', safe: false });
  expect(text({ copied: 78, notCopied: 1, otherFiles: 2 })).toMatchObject({ safe: false });
  expect(text({ copied: 79, otherFiles: 1 })).toEqual({ text: '79 photos copied. 1 other file is still only on the card.', safe: false });
  expect(text({ copied: 12, notCopied: 67, cancelled: true })).toEqual({ text: '12 photos copied. 67 others are still only on the card.', safe: false });
  expect(text({ copied: 12, cancelled: true })).toBeNull();
  expect(text({ copied: 12, otherFiles: undefined })).toBeNull();
  expect(text({ copied: 12, notCopied: 67, unfinished: true })).toBeNull();
});
