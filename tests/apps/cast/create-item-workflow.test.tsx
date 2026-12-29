// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppSnapshot } from '@lumacast/protocol';
import { CreateItemDialog, buildPositionOptions } from '@renderer/features/items/create-item-dialog';
import { CreateItemDropZone } from '@renderer/features/items/create-item-drop-zone';

const fixture = vi.hoisted(() => ({
  snapshot: null as AppSnapshot | null,
  createItem: vi.fn(),
  close: vi.fn(),
}));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ snapshot: fixture.snapshot }) }));
vi.mock('@renderer/contexts/navigation-context', () => ({ useNavigation: () => ({ createItem: fixture.createItem }), useNavigationActions: () => ({ createItem: fixture.createItem }) }));

const separator = { id: 'sep', playlistId: 'list', kind: 'separator' as const, label: 'Opening', colorKey: null, order: 0, createdAt: '', updatedAt: '' };
const entry = {
  id: 'entry', playlistId: 'list', kind: 'item' as const, reference: { type: 'lyric' as const, itemId: 'song' },
  presentationId: null, lyricId: 'song', order: 1, createdAt: '', updatedAt: '',
};
const unresolved = { ...entry, id: 'missing', reference: { type: 'presentation' as const, itemId: 'missing' }, presentationId: 'missing', lyricId: null };
beforeEach(() => {
  fixture.createItem.mockReset();
  fixture.close.mockReset();
  fixture.snapshot = {
    presentations: [], lyrics: [{ id: 'song', title: 'Morning', order: 0, createdAt: '', updatedAt: '' }],
    slides: [], slideElements: [], mediaAssets: [], overlays: [], lyricThemes: [], overlayThemes: [], stages: [],
    presentationThemes: [{ id: 'theme', slideId: 'theme-slide', name: 'Blue', width: 1920, height: 1080, elements: [], order: 0, createdAt: '', updatedAt: '' }],
    playlists: [{ id: 'list', name: 'Sunday', icon: null, order: 0, createdAt: '', updatedAt: '' }],
    playlistEntries: [entry, separator], cues: [], automations: [], triggerBindings: [], slideTags: [], timers: [],
  };
});
afterEach(cleanup);

async function choose(label: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' });
  const item = await screen.findByRole('option', { name: option });
  fireEvent.pointerDown(item);
  fireEvent.click(item);
}

it('lists separators, resolved items, missing items and the end position', () => {
  expect(buildPositionOptions([separator, entry, unresolved], (ref) => ref?.id === 'song'
    ? { id: 'song', title: 'Morning', order: 0, createdAt: '', updatedAt: '' } : null)).toEqual([
    { value: '0', label: 'Before separator "Opening"' },
    { value: '1', label: 'Before "Morning"' },
    { value: '2', label: 'Before "item"' },
    { value: '3', label: 'At the end' },
  ]);
});

it('creates with a theme and position, keeps the form on failure, and resets on reopen', async () => {
  fixture.createItem.mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce(undefined);
  const view = render(<CreateItemDialog isOpen onClose={fixture.close} />);
  const dialog = screen.getByRole('dialog', { name: 'New presentation' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'Welcome' } });
  await choose('Theme', 'Blue');
  await choose('Add to playlist', 'Sunday');
  await choose('Position', 'Before "Morning"');
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'New' })); });
  expect(fixture.close).not.toHaveBeenCalled();
  expect(fixture.createItem).toHaveBeenLastCalledWith({
    type: 'presentation', name: 'Welcome', themeId: 'theme', playlistId: 'list', position: 1,
  });
  await act(async () => { fireEvent.keyDown(within(dialog).getByRole('textbox', { name: 'Name' }), { key: 'Enter' }); });
  expect(fixture.close).toHaveBeenCalledTimes(1);
  view.rerender(<CreateItemDialog isOpen={false} onClose={fixture.close} />);
  view.rerender(<CreateItemDialog isOpen onClose={fixture.close} />);
  expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('');
  expect(screen.getByRole('combobox', { name: 'Theme' }).textContent).toContain('No theme');
}, 20000);

it('clears position when changing playlists and blocks duplicate submissions while pending', async () => {
  fixture.snapshot!.playlists.push({ id: 'empty', name: 'Empty', icon: null, order: 1, createdAt: '', updatedAt: '' });
  let finish!: () => void;
  fixture.createItem.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  render(<CreateItemDialog isOpen onClose={fixture.close} />);
  await choose('Add to playlist', 'Sunday');
  await choose('Position', 'Before separator "Opening"');
  await choose('Add to playlist', 'Empty');
  expect(screen.getByRole('combobox', { name: 'Position' }).textContent).toContain('At the end');
  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  expect((screen.getByRole('button', { name: 'Creating…' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Enter' });
  expect(fixture.createItem).toHaveBeenCalledTimes(1);
  expect(fixture.createItem).toHaveBeenCalledWith({ type: 'presentation', name: '', themeId: undefined, playlistId: 'empty', position: undefined });
  await act(async () => finish());
  expect(fixture.close).toHaveBeenCalledTimes(1);
}, 20000);

it('activates the matching empty state action', () => {
  const activate = vi.fn();
  render(<CreateItemDropZone itemType="lyric" onActivate={activate} />);
  fireEvent.click(screen.getByRole('button', { name: 'Create lyric' }));
  expect(activate).toHaveBeenCalledTimes(1);
});
