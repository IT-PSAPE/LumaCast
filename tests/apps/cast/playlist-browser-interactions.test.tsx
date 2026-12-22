// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { AppSnapshot } from '@lumacast/protocol';
import { ConfirmProvider } from '@lumacast/ui';
import { TestCastProvider, makeSnapshot, songRow, separator, playlist, otherPlaylist } from './fixtures/navigation-workflow';
import { NavigationProvider } from '../../../apps/cast/renderer/contexts/navigation-context';
import { SlideProvider } from '../../../apps/cast/renderer/contexts/slide-context';
import { PlaylistRowsBrowser } from '../../../apps/cast/renderer/features/playlists/playlist-rows-browser';
import { PlaylistPanels } from '../../../apps/cast/renderer/features/playlists/playlist-panels';
import { SplitPanel } from '../../../apps/cast/renderer/components/layout/panel-split/split-panel';
import { PlaylistRow } from '../../../apps/cast/renderer/features/playlists/playlist-row';
import { getSeparatorColors } from '../../../apps/cast/renderer/features/playlists/separator-color';
import { writeItemDragData } from '../../../apps/cast/renderer/utils/item-drag';

const api = vi.hoisted(() => ({
  removePlaylistRow: vi.fn(), movePlaylistRow: vi.fn(), addItemToPlaylist: vi.fn(), renamePresentation: vi.fn(),
  renameSeparator: vi.fn(), setSeparatorColor: vi.fn(), createSeparator: vi.fn(), renamePlaylist: vi.fn(),
  setPlaylistIcon: vi.fn(), deletePlaylist: vi.fn(), movePlaylist: vi.fn(), createPlaylist: vi.fn(),
  setPlaylistOrder: vi.fn(),
}));
const originalAsyncTimeout = getConfig().asyncUtilTimeout;
beforeAll(() => {
  configure({ asyncUtilTimeout: 5000 });
});
afterAll(() => {
  configure({ asyncUtilTimeout: originalAsyncTimeout });
});
vi.mock('../../../apps/cast/renderer/contexts/app-context', async () => ({
  useCast: (await import('./fixtures/navigation-workflow')).useTestCast,
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useThemeEditor: () => ({ resolveThemeIdForMutation: async (id: string) => id }),
}));
vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({ castApi: api }));
// Virtualization depends on browser layout. The rows and sortable sensors remain real.
vi.mock('../../../apps/cast/renderer/components/layout/virtualized-list', () => ({
  VirtualizedList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function Wrapper({ children, initialSnapshot }: { children: ReactNode; initialSnapshot?: AppSnapshot }) {
  return <TestCastProvider initialSnapshot={initialSnapshot}><NavigationProvider><SlideProvider><ConfirmProvider>{children}</ConfirmProvider></SlideProvider></NavigationProvider></TestCastProvider>;
}
function row(text: string): HTMLElement {
  const element = screen.getAllByText(text)[0].closest<HTMLElement>('[role="button"]');
  if (!element) throw new Error(`Missing row for ${text}`);
  return element;
}
async function menu(text: string, item: string) {
  fireEvent.contextMenu(row(text), { clientX: 30, clientY: 30 });
  const option = await screen.findByRole('menuitem', { name: item });
  fireEvent.click(option);
}

it('browses playlist items without taking, skips separators, and stops at the boundaries', () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  const surface = screen.getByTestId('playlist-row-drop-surface');
  fireEvent.keyDown(row('Welcome'), { key: 'PageDown', shiftKey: true });
  expect(row('Morning').getAttribute('aria-current')).not.toBe('true');
  fireEvent.keyDown(row('Welcome'), { key: 'PageDown' });
  expect(row('Morning').getAttribute('aria-current')).toBe('true');
  expect(document.activeElement).toBe(surface);
  fireEvent.keyDown(surface, { key: 'PageUp', repeat: true });
  expect(row('Welcome').getAttribute('aria-current')).toBe('true');
  fireEvent.keyDown(surface, { key: 'PageUp' });
  expect(row('Welcome').getAttribute('aria-current')).toBe('true');
});

it('renames a focused playlist row and toggles selection without opening another playlist', async () => {
  render(<SplitPanel><PlaylistPanels /></SplitPanel>, { wrapper: Wrapper });
  const sunday = row('Sunday');
  const evening = row('Evening');
  fireEvent.keyDown(evening, { key: ' ', shiftKey: true });
  expect(sunday.getAttribute('aria-current')).toBe('true');
  expect(evening.getAttribute('aria-current')).not.toBe('true');
  fireEvent.keyDown(evening, { key: 'F2', altKey: true });
  expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
  fireEvent.keyDown(evening, { key: 'F2' });
  const input = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(input, { target: { value: 'Night' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.renamePlaylist).toHaveBeenCalledWith('other', 'Night'));
  fireEvent.keyDown(sunday, { key: 'PageDown' });
  expect(row('Evening').getAttribute('aria-current')).toBe('true');
}, 20000);
function transfer(data: Record<string, string> = {}) {
  return {
    types: Object.keys(data),
    effectAllowed: '', dropEffect: '',
    getData: (type: string) => data[type] ?? '',
    setData: (type: string, value: string) => { data[type] = value; },
  } as unknown as DataTransfer;
}
beforeEach(() => {
  vi.resetAllMocks();
  for (const fn of Object.values(api)) fn.mockResolvedValue(makeSnapshot());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', MouseEvent);
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

it('selects and renames rows, then confirms or cancels removal', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  expect(screen.getByText('Items')).toBeTruthy();
  const deck = row('Welcome');
  fireEvent.keyDown(deck, { key: 'Enter' });
  expect(deck.getAttribute('aria-current')).toBe('true');
  fireEvent.doubleClick(screen.getAllByText('Welcome')[0]);
  const input = screen.getByRole('textbox', { name: 'Name' });
  fireEvent.change(input, { target: { value: 'Changed' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(api.renamePresentation).not.toHaveBeenCalled();
  fireEvent.doubleClick(screen.getAllByText('Welcome')[0]);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Changed  ' } });
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  await waitFor(() => expect(api.renamePresentation).toHaveBeenCalledWith('deck', 'Changed'));
  fireEvent.keyDown(row('Morning'), { key: 'Delete' });
  let dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText('Remove "Morning" from playlist?')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(api.removePlaylistRow).not.toHaveBeenCalled();
  fireEvent.keyDown(row('Morning'), { key: 'Backspace' });
  dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(api.removePlaylistRow).toHaveBeenCalledWith(songRow.id));
}, 20000);

it('moves and renames separators', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  fireEvent.contextMenu(row('Part two'));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move up' }));
  await waitFor(() => expect(api.movePlaylistRow).toHaveBeenCalledWith(separator.id, 0));
  fireEvent.contextMenu(row('Part two'));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  const input = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(input, { target: { value: 'Intermission' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.renameSeparator).toHaveBeenCalledWith(separator.id, 'Intermission'));
}, 20000);

it('confirms separator deletion and disables movement beyond the first row', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  fireEvent.contextMenu(row('Part two'));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText('Delete "Part two"?')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  fireEvent.contextMenu(row('Welcome'));
  const moveUp = await screen.findByRole('menuitem', { name: 'Move up' });
  expect(moveUp.getAttribute('aria-disabled')).toBe('true');
}, 20000);

it('accepts typed item drops at row boundaries and ignores malformed or unrelated drops', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  const surface = screen.getByTestId('playlist-row-drop-surface');
  const data: Record<string, string> = {};
  const dt = transfer(data);
  writeItemDragData(dt, { type: 'lyric', id: 'song' });
  // Browser DataTransfer.types updates after setData.
  Object.defineProperty(dt, 'types', { value: Object.keys(data) });
  const over = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 100 });
  Object.defineProperty(over, 'dataTransfer', { value: dt });
  fireEvent(row('Part two'), over);
  fireEvent.drop(row('Part two'), { dataTransfer: dt });
  await waitFor(() => expect(api.addItemToPlaylist).toHaveBeenCalledWith('list', { type: 'lyric', id: 'song' }, 2));
  fireEvent.dragOver(surface, { dataTransfer: dt });
  fireEvent.drop(surface, { dataTransfer: dt });
  await waitFor(() => expect(api.addItemToPlaylist).toHaveBeenLastCalledWith('list', { type: 'lyric', id: 'song' }, 4));
  const malformed = transfer({ 'application/x-lumacast-item': '{bad' });
  fireEvent.dragOver(surface, { dataTransfer: malformed });
  fireEvent.drop(surface, { dataTransfer: malformed });
  fireEvent.drop(surface, { dataTransfer: transfer({ 'text/plain': 'not an item' }) });
  expect(api.addItemToPlaylist).toHaveBeenCalledTimes(2);
}, 20000);

it('selects playlists, changes names, and confirms deletion through row menus', async () => {
  render(<><PlaylistRow playlist={playlist} /><PlaylistRow playlist={otherPlaylist} /></>, { wrapper: Wrapper });
  fireEvent.click(row('Evening'));
  expect(row('Evening').getAttribute('aria-current')).toBe('true');
  fireEvent.doubleClick(screen.getByText('Evening'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Night' } });
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  await waitFor(() => expect(api.renamePlaylist).toHaveBeenCalledWith('other', 'Night'));
  await menu('Evening', 'Delete');
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText('Delete "Evening"?')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deletePlaylist).toHaveBeenCalledWith('other'));
}, 20000);

it('keeps the remaining selection after a grouped removal fails', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  fireEvent.click(row('Morning'));
  fireEvent.click(row('Part two'), { ctrlKey: true });
  api.removePlaylistRow.mockResolvedValueOnce(makeSnapshot()).mockRejectedValueOnce(new Error('Already removed'));
  await menu('Part two', 'Remove 2 rows from playlist');
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(api.removePlaylistRow).not.toHaveBeenCalled();
  fireEvent.keyDown(row('Part two'), { key: 'Delete' });
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(api.removePlaylistRow).toHaveBeenCalledTimes(2));
  expect(api.removePlaylistRow.mock.calls.map(([id]) => id)).toEqual([separator.id, songRow.id]);
  fireEvent.contextMenu(row('Morning'));
  expect(await screen.findByRole('menuitem', { name: 'Remove from playlist' })).toBeTruthy();
}, 20000);

it('absorbs rejected one-shot playlist mutations after the store reports the failure', async () => {
  render(<PlaylistRow playlist={playlist} />, { wrapper: Wrapper });
  api.movePlaylist.mockRejectedValueOnce(new Error('Move failed'));
  await menu('Sunday', 'Move down');
  await waitFor(() => expect(api.movePlaylist).toHaveBeenCalledWith('list', 'down'));
  api.deletePlaylist.mockRejectedValueOnce(new Error('Delete failed'));
  await menu('Sunday', 'Delete');
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deletePlaylist).toHaveBeenCalledWith('list'));
}, 20000);

it('reorders selected rows with the keyboard and reverts a rejected drop', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const labels = Array.from(document.querySelectorAll('[data-rename-field="display"]'));
    const label = this.matches('[data-rename-field="display"]') ? this : this.querySelector('[data-rename-field="display"]');
    const index = label ? labels.indexOf(label) : 0;
    return new DOMRect(0, Math.max(0, index) * 40, 200, 32);
  });
  const deck = row('Welcome');
  fireEvent.click(deck);
  fireEvent.click(row('Part two'), { ctrlKey: true });
  fireEvent.keyDown(deck, { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getAllByText('Welcome').length).toBeGreaterThan(2));
  // The keyboard sensor attaches its document listener on the next task.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  await waitFor(() => {
    const labels = Array.from(screen.getByTestId('playlist-row-drop-surface').querySelectorAll('[data-rename-field="display"]'));
    expect(labels.map((label) => label.textContent)).toEqual(['Morning', 'Welcome', 'Part two', 'Welcome']);
  });
  api.movePlaylistRow.mockRejectedValueOnce(new Error('Reorder failed'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  fireEvent.keyDown(document, { key: ' ', code: 'Space' });
  await waitFor(() => expect(api.movePlaylistRow).toHaveBeenCalled());
  await waitFor(() => expect(log).toHaveBeenCalled());
  await waitFor(() => expect(screen.getAllByText('Welcome')).toHaveLength(2));
  log.mockRestore();
  rect.mockRestore();
}, 20000);

it('creates and manages playlists from the full panel', async () => {
  render(<SplitPanel><PlaylistPanels /></SplitPanel>, { wrapper: Wrapper });
  expect(screen.getByText('Playlists')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'New playlist' }));
  await waitFor(() => expect(api.createPlaylist).toHaveBeenCalledWith('New Playlist'));
  fireEvent.click(screen.getByRole('button', { name: 'New separator' }));
  await waitFor(() => expect(api.createSeparator).toHaveBeenCalledWith('list', 'New Separator'));
  fireEvent.click(row('Sunday'));
  fireEvent.click(row('Evening'), { ctrlKey: true });
  await menu('Sunday', 'Delete 2 playlists');
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deletePlaylist).toHaveBeenCalledTimes(2));
  expect(api.deletePlaylist.mock.calls.map(([id]) => id)).toEqual(['list', 'other']);
}, 20000);

it('moves grouped rows in order and retains the unprocessed rows on failure', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  fireEvent.click(row('Part two'));
  fireEvent.click(row('Morning'), { ctrlKey: true });
  api.movePlaylistRow.mockResolvedValueOnce(makeSnapshot()).mockRejectedValueOnce(new Error('Move failed'));
  await menu('Part two', 'Move up');
  await waitFor(() => expect(api.movePlaylistRow).toHaveBeenCalledTimes(2));
  expect(api.movePlaylistRow.mock.calls).toEqual([[separator.id, 0], [songRow.id, 1]]);
  fireEvent.contextMenu(row('Morning'));
  expect(await screen.findByRole('menuitem', { name: 'Remove from playlist' })).toBeTruthy();
}, 20000);

it('persists separator colors and handles a failed color change', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  fireEvent.contextMenu(row('Part two'));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Color' }));
  const red = await screen.findByRole('menuitem', { name: 'Red' });
  api.setSeparatorColor.mockRejectedValueOnce(new Error('Color unavailable'));
  fireEvent.click(red);
  await waitFor(() => expect(api.setSeparatorColor).toHaveBeenCalledWith(separator.id, 'red'));
  fireEvent.contextMenu(row('Part two'));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Color' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Default' }));
  await waitFor(() => expect(api.setSeparatorColor).toHaveBeenLastCalledWith(separator.id, null));
}, 20000);

it('handles failed creation and opens the newly created separator for editing', async () => {
  render(<SplitPanel><PlaylistPanels /></SplitPanel>, { wrapper: Wrapper });
  api.createPlaylist.mockRejectedValueOnce(new Error('Create failed'));
  fireEvent.click(screen.getByRole('button', { name: 'New playlist' }));
  await waitFor(() => expect(api.createPlaylist).toHaveBeenCalled());
  api.createSeparator.mockRejectedValueOnce(new Error('Create failed'));
  fireEvent.click(screen.getByRole('button', { name: 'New separator' }));
  await waitFor(() => expect(api.createSeparator).toHaveBeenCalled());
  const snapshot = makeSnapshot();
  const divider = { ...separator, id: 'new-divider', label: 'New Separator', order: 4 };
  api.createSeparator.mockResolvedValueOnce({
    ...snapshot, playlistEntries: [...snapshot.playlistEntries, divider], upserts: { playlistEntries: [divider] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'New separator' }));
  const input = await screen.findByRole('textbox', { name: 'Name' });
  expect((input as HTMLInputElement).value).toBe('New Separator');
  fireEvent.keyDown(input, { key: 'Escape' });
}, 20000);

it('moves a selected block down and clears keyboard selection with Escape', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  fireEvent.click(row('Welcome'));
  fireEvent.click(row('Part two'), { ctrlKey: true });
  await menu('Part two', 'Move down');
  await waitFor(() => expect(api.movePlaylistRow).toHaveBeenCalledTimes(2));
  expect(api.movePlaylistRow.mock.calls).toEqual([[separator.id, 2], ['deck-row', 1]]);
  fireEvent.keyDown(row('Morning'), { ctrlKey: true, key: 'a' });
  fireEvent.contextMenu(row('Morning'));
  expect(await screen.findByRole('menuitem', { name: 'Remove 4 rows from playlist' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.keyDown(screen.getByTestId('playlist-row-drop-surface'), { key: 'Escape' });
  fireEvent.contextMenu(row('Morning'));
  expect(await screen.findByRole('menuitem', { name: 'Remove from playlist' })).toBeTruthy();
}, 20000);

it('preserves selection after a grouped playlist move fails', async () => {
  render(<SplitPanel><PlaylistPanels /></SplitPanel>, { wrapper: Wrapper });
  fireEvent.keyDown(row('Sunday'), { key: 'a', ctrlKey: true });
  api.movePlaylist.mockResolvedValueOnce(makeSnapshot()).mockRejectedValueOnce(new Error('Move failed'));
  await menu('Sunday', 'Move down');
  await waitFor(() => expect(api.movePlaylist).toHaveBeenCalledTimes(2));
  expect(api.movePlaylist.mock.calls).toEqual([['other', 'down'], ['list', 'down']]);
  fireEvent.contextMenu(row('Sunday'));
  expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeTruthy();
}, 20000);

it('changes a playlist icon through its picker', async () => {
  render(<PlaylistRow playlist={playlist} />, { wrapper: Wrapper });
  await menu('Sunday', 'Change icon');
  const toolbar = await screen.findByRole('toolbar', { name: 'Playlist icon' });
  const list = within(toolbar).getByRole('button', { name: 'List' });
  list.focus();
  fireEvent.keyDown(toolbar, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(within(toolbar).getByRole('button', { name: 'Calendar' }));
  fireEvent.click(within(toolbar).getByRole('button', { name: 'Sun' }));
  await waitFor(() => expect(api.setPlaylistIcon).toHaveBeenCalledWith('list', 'sun'));
}, 20000);

it('handles empty playlists, missing references and stored separator colors', () => {
  const snapshot = makeSnapshot();
  function EmptyWrapper({ children }: { children: ReactNode }) {
    return <Wrapper initialSnapshot={{ ...snapshot, playlists: [], playlistEntries: [] }}>{children}</Wrapper>;
  }
  const empty = render(<PlaylistRowsBrowser />, { wrapper: EmptyWrapper });
  expect(screen.getByText('Select a playlist')).toBeTruthy();
  empty.unmount();
  function NoRowsWrapper({ children }: { children: ReactNode }) {
    return <Wrapper initialSnapshot={{ ...snapshot, playlistEntries: [] }}>{children}</Wrapper>;
  }
  const noRows = render(<PlaylistRowsBrowser />, { wrapper: NoRowsWrapper });
  expect(screen.getByText('No items yet')).toBeTruthy();
  noRows.unmount();
  function BrokenWrapper({ children }: { children: ReactNode }) {
    return <Wrapper initialSnapshot={{ ...snapshot, presentations: [] }}>{children}</Wrapper>;
  }
  render(<PlaylistRowsBrowser />, { wrapper: BrokenWrapper });
  expect(screen.queryByText('Welcome')).toBeNull();
  expect(screen.getByText('Morning')).toBeTruthy();
  expect(getSeparatorColors('divider', null)).toEqual(getSeparatorColors('divider', null));
  expect(getSeparatorColors('divider', 'red').backgroundColor).toBe('rgba(220, 38, 38, 0.18)');
  expect(getSeparatorColors('divider', 'missing')).toEqual({
    backgroundColor: 'transparent', textColor: 'var(--text-color-primary)',
  });
}, 20000);

it('handles single-item menu actions when the row changes elsewhere', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  api.movePlaylistRow.mockRejectedValueOnce(new Error('Row removed'));
  await menu('Welcome', 'Move down');
  await waitFor(() => expect(api.movePlaylistRow).toHaveBeenCalledWith('deck-row', 1));
  api.renamePresentation.mockRejectedValueOnce(new Error('Item removed'));
  await menu('Welcome', 'Rename');
  const input = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(input, { target: { value: 'Updated' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.renamePresentation).toHaveBeenCalledWith('deck', 'Updated'));
  api.removePlaylistRow.mockRejectedValueOnce(new Error('Row removed'));
  await menu('Welcome', 'Remove from playlist');
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(api.removePlaylistRow).toHaveBeenCalledWith('deck-row'));
}, 20000);

it('handles separator actions when persistence fails', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  api.movePlaylistRow.mockRejectedValueOnce(new Error('Row removed'));
  fireEvent.keyDown(row('Part two'), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move down' }));
  await waitFor(() => expect(api.movePlaylistRow).toHaveBeenCalledWith(separator.id, 2));
  api.renameSeparator.mockRejectedValueOnce(new Error('Row removed'));
  await menu('Part two', 'Rename');
  const input = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(input, { target: { value: 'Bridge' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.renameSeparator).toHaveBeenCalledWith(separator.id, 'Bridge'));
  api.removePlaylistRow.mockRejectedValueOnce(new Error('Row removed'));
  fireEvent.keyDown(row('Part two'), { key: 'Delete' });
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.removePlaylistRow).toHaveBeenCalledWith(separator.id));
}, 20000);

it('lifts a separator with the keyboard and commits its new position', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  const separatorRow = row('Part two');
  fireEvent.keyDown(separatorRow, { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getAllByText('Part two')).toHaveLength(2));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Picked up Part two. Current position 2 of 4.'));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  await waitFor(() => {
    const labels = Array.from(screen.getByTestId('playlist-row-drop-surface').querySelectorAll('[data-rename-field="display"]'));
    expect(labels.map((label) => label.textContent)).toEqual(['Welcome', 'Morning', 'Part two', 'Welcome']);
  });
  let finishMove!: (snapshot: AppSnapshot) => void;
  api.movePlaylistRow.mockReturnValueOnce(new Promise<AppSnapshot>((resolve) => { finishMove = resolve; }));
  fireEvent.keyDown(document, { key: ' ', code: 'Space' });
  await waitFor(() => expect(api.movePlaylistRow).toHaveBeenCalledWith(separator.id, 2));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Dropped Part two at position 3 of 4.'));
  await act(async () => { finishMove(makeSnapshot()); });
}, 20000);

it('reverses at the boundary of a selected block without losing a keyboard step', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  fireEvent.click(row('Part two'));
  fireEvent.click(row('Morning'), { ctrlKey: true });
  const last = screen.getAllByText('Welcome')[1].closest<HTMLElement>('[role="button"]')!;
  fireEvent.click(last, { ctrlKey: true });
  fireEvent.keyDown(row('Part two'), { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getAllByText('Part two')).toHaveLength(2));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  fireEvent.keyDown(document, { key: 'ArrowUp', code: 'ArrowUp' });
  await waitFor(() => {
    const labels = Array.from(screen.getByTestId('playlist-row-drop-surface').querySelectorAll('[data-rename-field="display"]'));
    expect(labels.map((label) => label.textContent)).toEqual(['Part two', 'Morning', 'Welcome', 'Welcome']);
  }, { timeout: 2000 });
  fireEvent.keyDown(document, { key: 'ArrowUp', code: 'ArrowUp' });
  fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  await waitFor(() => {
    const labels = Array.from(screen.getByTestId('playlist-row-drop-surface').querySelectorAll('[data-rename-field="display"]'));
    expect(labels.map((label) => label.textContent)).toEqual(['Welcome', 'Part two', 'Morning', 'Welcome']);
  });
  const focusedSeparator = row('Part two');
  act(() => focusedSeparator.focus());
  expect(document.activeElement).toBe(focusedSeparator);
  fireEvent.keyDown(focusedSeparator, { key: 'Escape', code: 'Escape' });
  await waitFor(() => {
    const labels = Array.from(screen.getByTestId('playlist-row-drop-surface').querySelectorAll('[data-rename-field="display"]'));
    expect(labels.map((label) => label.textContent)).toEqual(['Welcome', 'Part two', 'Morning', 'Welcome']);
  });
  expect(api.movePlaylistRow).not.toHaveBeenCalled();
}, 20000);

it('prevents row dragging while an item from the bin owns the drop surface', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  const data = { 'application/x-lumacast-item': JSON.stringify({ itemType: 'lyric', itemId: 'song' }) };
  const dt = transfer(data);
  fireEvent.dragOver(screen.getByTestId('playlist-row-drop-surface'), { dataTransfer: dt });
  fireEvent.keyDown(row('Welcome'), { key: ' ', code: 'Space' });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const visibleWelcomeLabels = screen.getAllByText('Welcome').length;
  fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
  expect(visibleWelcomeLabels).toBe(2);
  expect(api.movePlaylistRow).not.toHaveBeenCalled();
}, 20000);

it('announces playlist names during keyboard reordering', async () => {
  render(<SplitPanel><PlaylistPanels /></SplitPanel>, { wrapper: Wrapper });
  fireEvent.keyDown(row('Sunday'), { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getAllByRole('status').map((region) => region.textContent))
    .toContain('Picked up Sunday. Current position 1 of 2.'));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(screen.getAllByRole('status').map((region) => region.textContent))
    .toContain('Cancelled dragging Sunday.'));
  expect(api.setPlaylistOrder).not.toHaveBeenCalled();
}, 20000);

it('restores the saved order when a second keyboard drag is cancelled', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  const snapshot = makeSnapshot();
  api.movePlaylistRow.mockResolvedValueOnce({
    ...snapshot,
    playlistEntries: snapshot.playlistEntries.map((entry) => (
      entry.id === 'deck-row' ? { ...entry, order: 1 } : entry.id === separator.id ? { ...entry, order: 0 } : entry
    )),
  });
  const labels = () => Array.from(screen.getByTestId('playlist-row-drop-surface').querySelectorAll('[data-rename-field="display"]'))
    .map((label) => label.textContent);
  fireEvent.keyDown(row('Welcome'), { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Picked up Welcome'));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  await waitFor(() => expect(labels()).toEqual(['Part two', 'Welcome', 'Morning', 'Welcome']));
  fireEvent.keyDown(document, { key: ' ', code: 'Space' });
  await waitFor(() => expect(api.movePlaylistRow).toHaveBeenCalledWith('deck-row', 1));
  await waitFor(() => expect(screen.getAllByText('Welcome')).toHaveLength(2));
  fireEvent.keyDown(row('Part two'), { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Picked up Part two'));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  await waitFor(() => expect(labels()).toEqual(['Welcome', 'Part two', 'Morning', 'Welcome']));
  const focusedSeparator = row('Part two');
  act(() => focusedSeparator.focus());
  expect(document.activeElement).toBe(focusedSeparator);
  fireEvent.keyDown(focusedSeparator, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(labels()).toEqual(['Part two', 'Welcome', 'Morning', 'Welcome']));
  expect(api.movePlaylistRow).toHaveBeenCalledTimes(1);
}, 20000);

it('moves selected playlist entries up in order', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  fireEvent.click(row('Part two'));
  fireEvent.click(row('Morning'), { ctrlKey: true });
  await menu('Morning', 'Move up');
  await waitFor(() => expect(api.movePlaylistRow).toHaveBeenCalledTimes(2));
  expect(api.movePlaylistRow.mock.calls).toEqual([[separator.id, 0], [songRow.id, 1]]);
}, 20000);

it('moves a playlist up and renames it from its menu', async () => {
  render(<PlaylistRow playlist={otherPlaylist} />, { wrapper: Wrapper });
  await menu('Evening', 'Move up');
  await waitFor(() => expect(api.movePlaylist).toHaveBeenCalledWith('other', 'up'));
  await menu('Evening', 'Rename');
  const input = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(input, { target: { value: 'Night' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.renamePlaylist).toHaveBeenCalledWith('other', 'Night'));
}, 20000);

it('retains the unprocessed playlist selection after a deletion fails', async () => {
  render(<SplitPanel><PlaylistPanels /></SplitPanel>, { wrapper: Wrapper });
  fireEvent.click(row('Sunday'));
  fireEvent.click(row('Evening'), { ctrlKey: true });
  await menu('Sunday', 'Delete 2 playlists');
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(api.deletePlaylist).not.toHaveBeenCalled();
  api.deletePlaylist.mockResolvedValueOnce(makeSnapshot()).mockRejectedValueOnce(new Error('Delete failed'));
  await menu('Sunday', 'Delete 2 playlists');
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deletePlaylist).toHaveBeenCalledTimes(2));
  expect(api.deletePlaylist.mock.calls).toEqual([['list'], ['other']]);
  fireEvent.contextMenu(row('Evening'));
  expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeTruthy();
}, 20000);

it('keeps the drop indicator while crossing children and clears it on leaving', async () => {
  render(<PlaylistRowsBrowser />, { wrapper: Wrapper });
  const surface = screen.getByTestId('playlist-row-drop-surface');
  const dt = transfer({ 'application/x-lumacast-item': JSON.stringify({ itemType: 'lyric', itemId: 'song' }) });
  const indicator = () => surface.querySelector('[class*="bg-brand"][class*="-translate-y-1/2"]');
  fireEvent.dragOver(surface, { dataTransfer: dt });
  expect(indicator()).toBeTruthy();
  fireEvent(surface, new MouseEvent('dragleave', { bubbles: true, relatedTarget: row('Welcome') }));
  expect(indicator()).toBeTruthy();
  fireEvent(surface, new MouseEvent('dragleave', { bubbles: true, relatedTarget: document.body }));
  expect(indicator()).toBeNull();
  api.addItemToPlaylist.mockRejectedValueOnce(new Error('Item removed'));
  fireEvent.drop(surface, { dataTransfer: dt });
  await waitFor(() => expect(api.addItemToPlaylist).toHaveBeenCalledWith('list', { type: 'lyric', id: 'song' }, 4));
}, 20000);
