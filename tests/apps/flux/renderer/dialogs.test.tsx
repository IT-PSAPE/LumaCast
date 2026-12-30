// @vitest-environment jsdom
// Export names, the pages of Settings, and the ratio menu of the crop.
import { OverlayStackProvider, TooltipProvider } from '@lumacast/ui';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DesktopAPI } from '../../../../apps/flux/shared/desktop-api';
import { ExportDialog } from '../../../../apps/flux/renderer/dialogs/ExportDialog';
import { SettingsDialog } from '../../../../apps/flux/renderer/dialogs/SettingsDialog';
import { CropPanel } from '../../../../apps/flux/renderer/inspector/CropPanel';
import { useCommands } from '../../../../apps/flux/renderer/shell/use-commands';
import { SessionContext } from '../../../../apps/flux/renderer/state/context';
import { readPrefs } from '../../../../apps/flux/renderer/state/prefs';
import { StoreContext } from '../../../../apps/flux/renderer/state/store';
import { openWindow, photo } from './library';

vi.mock('../../../../apps/flux/renderer/assistant', () => ({
  AssistantSettings: ({ part }: { part: string }) => <p>Assistant, {part}</p>,
  useAssistantActions: () => ({ toggle: () => undefined }),
}));

// Opening a dialog here is about a second of computing: Base UI asks for the style of each element, and jsdom works
// it out anew each time. A busy runner has needed five times that, the usual limit.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  const overlay = document.createElement('div');
  overlay.id = 'overlay-root';
  document.body.append(overlay);
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('lumaflux', { command: async () => '/home/me/Pictures/LumaFlux', render: async () => null, onMenuCommand: () => () => undefined, chooseDirectory: async () => '/out' } as unknown as DesktopAPI);
  Element.prototype.getAnimations ??= () => [];
});
afterEach(() => { cleanup(); document.getElementById('overlay-root')?.remove(); vi.unstubAllGlobals(); });

type Window = Awaited<ReturnType<typeof openWindow>>;
const show = (window: Window, children: ReactNode) =>
  render(<OverlayStackProvider><TooltipProvider><StoreContext.Provider value={window.store}><SessionContext.Provider value={window.session}>{children}</SessionContext.Provider></StoreContext.Provider></TooltipProvider></OverlayStackProvider>);
async function choose(menu: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: menu }));
  const row = await screen.findByRole('option', { name: option });
  fireEvent.pointerDown(row);
  fireEvent.click(row);
}

it('numbers photos that share a name, in the order shown, and shows the first one', async () => {
  const window = await openWindow([photo('b'), photo('a'), photo('c')], { export_photos: () => ({ id: 'job' }) });
  window.store.set({ selected: ['c', 'a'] });
  const view = show(window, <ExportDialog selected onClose={() => undefined} />);
  expect(screen.getByText('a.jpg')).toBeTruthy();
  await choose('Name', 'Custom name');
  // It starts with the shoot's name.
  expect(screen.getByText('one-001.jpg')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Start at'), { target: { value: '998' } });
  fireEvent.change(screen.getByLabelText('Prefix'), { target: { value: 'LF' } });
  expect(screen.getByText('LF-one-998.jpg')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Export 2 photos' }));
  await waitFor(() => expect(window.sent('export_photos')).toHaveLength(1));
  expect(window.sent('export_photos')[0]).toMatchObject({ ids: ['a', 'c'], directory: '/out', naming: { base: 'custom', custom: 'one', prefix: 'LF', suffix: 'number', start: 998 } });
  view.unmount();
  // The choices are there again; the start number and the name of that shoot are not.
  window.store.set({ shoots: [{ ...window.store.get().shoots[0]!, name: 'Gala' }] });
  show(window, <ExportDialog selected onClose={() => undefined} />);
  expect(screen.getByText('LF-Gala-001.jpg')).toBeTruthy();
});

it('never brings the name of one shoot into the next', async () => {
  const window = await openWindow([photo('a'), photo('b')], { export_photos: () => ({ id: 'job' }) });
  const name = () => screen.getByLabelText<HTMLInputElement>('Custom name').value;
  // Also not one that an earlier version kept.
  localStorage.setItem('lumaflux.export', JSON.stringify({ naming: { base: 'custom', custom: 'Christmas Eve', prefix: 'LF', suffix: 'number', start: 1 } }));
  const view = show(window, <ExportDialog selected={false} onClose={() => undefined} />);
  expect(name()).toBe('one');
  fireEvent.change(screen.getByLabelText('Custom name'), { target: { value: 'Winter party' } });
  fireEvent.click(screen.getByRole('button', { name: 'Export 2 photos' }));
  await waitFor(() => expect(window.sent('export_photos')[0]).toMatchObject({ naming: { custom: 'Winter party' } }));
  await waitFor(() => expect(localStorage.getItem('lumaflux.export')).toContain('/out'));
  expect(localStorage.getItem('lumaflux.export')).not.toContain('Winter party');
  view.unmount();
  window.store.set({ shoots: [{ ...window.store.get().shoots[0]!, name: 'Gala' }] });
  show(window, <ExportDialog selected={false} onClose={() => undefined} />);
  expect(name()).toBe('Gala');
  expect(screen.getByText('LF-Gala-001.jpg')).toBeTruthy();
});

it('reads the suffix an earlier version kept', async () => {
  localStorage.setItem('lumaflux.export', JSON.stringify({ format: 'png', suffix: '_web' }));
  show(await openWindow([photo('a')]), <ExportDialog selected onClose={() => undefined} />);
  expect(screen.getByText('a_web.png')).toBeTruthy();
});

it('has a page for each part of the settings', async () => {
  const window = await openWindow([photo('a')]);
  window.session.openSettings();
  show(window, <SettingsDialog onClose={() => undefined} />);
  const pages = within(screen.getByRole('navigation', { name: 'Settings' }));
  expect(pages.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['General', 'Import', 'Shortcuts', 'Providers', 'Chat', 'Permissions', 'Folders', 'Other apps']);
  expect(screen.getByRole('switch')).toBeTruthy();
  fireEvent.click(pages.getByRole('button', { name: 'Import' }));
  expect(await screen.findByText('Pictures/LumaFlux')).toBeTruthy();
  expect(screen.queryByRole('switch')).toBeNull();
  fireEvent.click(pages.getByRole('button', { name: 'Shortcuts' }));
  expect(screen.getByText('Lock the ratio')).toBeTruthy();
  fireEvent.click(pages.getByRole('button', { name: 'Other apps' }));
  expect(screen.getByText('Assistant, apps')).toBeTruthy();
});

it('opens Settings where the chat asks for', async () => {
  const window = await openWindow([photo('a')]);
  window.session.openSettings('folders');
  show(window, <SettingsDialog onClose={() => undefined} />);
  expect(screen.getByRole('heading', { name: 'Folders' })).toBeTruthy();
  expect(screen.getByText('Assistant, folders')).toBeTruthy();
});

function Cropping() { useCommands(); return <CropPanel />; }
async function crop() {
  const window = await openWindow([photo('a')]);
  window.session.setTool('crop');
  show(window, <Cropping />);
  return { ...window, menu: () => screen.getByRole('button', { name: /^Ratio,/ }), row: (name: string) => screen.findByRole('menuitemcheckbox', { name }) };
}

it('keeps a ratio someone made, and takes it away again', async () => {
  const { menu, row, store, saved } = await crop();
  expect(menu().textContent).toBe('Original');
  fireEvent.click(menu());
  expect(screen.queryByRole('menuitemcheckbox', { name: 'Custom' })).toBeNull();
  fireEvent.click(await screen.findByRole('menuitem', { name: 'New ratio…' }));
  const width = await screen.findByLabelText('Width');
  // The menu does not take the cursor back while it closes.
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  expect(document.activeElement).toBe(width);
  fireEvent.change(width, { target: { value: '1,91' } });
  const add = screen.getByRole<HTMLButtonElement>('button', { name: 'Add' });
  expect(add.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Height'), { target: { value: '1' } });
  fireEvent.click(add);
  await waitFor(() => expect(menu().textContent).toBe('1.91:1'));
  expect(saved('a').recipe.crop).toMatchObject({ width: 1 });
  expect(readPrefs().ratios).toEqual(['1.91:1']);
  fireEvent.click(menu());
  fireEvent.keyDown(await row('1.91:1'), { key: 'Delete' });
  await waitFor(() => expect(store.get().prefs.ratios).toEqual([]));
  // The frame stays as it is; it just follows no ratio of the menu any more.
  expect((await row('Custom')).getAttribute('aria-checked')).toBe('true');
});

it('swaps with X and locks with A while cropping', async () => {
  const { menu, session, store, saved } = await crop();
  session.setRatio('4:5');
  await waitFor(() => expect(menu().textContent).toBe('4:5'));
  fireEvent.keyDown(document.body, { key: 'x' });
  await waitFor(() => expect(menu().textContent).toBe('5:4'));
  fireEvent.keyDown(document.body, { key: 'a' });
  expect(store.get().ratioLock).toBe(false);
  expect(saved('a').flag).toBeNull();
  session.setTool('adjust');
  fireEvent.keyDown(document.body, { key: 'x' });
  await waitFor(() => expect(saved('a').flag).toBe('reject'));
});
