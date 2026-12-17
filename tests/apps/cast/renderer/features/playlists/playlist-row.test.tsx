import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Playlist } from '@lumacast/composition';
import { PlaylistRow } from '../../../../../../apps/cast/renderer/features/playlists/playlist-row';

const mocks = vi.hoisted(() => ({
  setCurrentPlaylistId: vi.fn(),
  renamePlaylist: vi.fn(),
  setPlaylistIcon: vi.fn(),
  clearRecentlyCreated: vi.fn(),
  deletePlaylist: vi.fn(),
  movePlaylist: vi.fn(),
  confirm: vi.fn(),
}));

const playlist = { id: 'pl-1', name: 'Sunday', icon: null, order: 0, createdAt: '', updatedAt: '' } as Playlist;

vi.mock('../../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({
    currentPlaylistId: null,
    setCurrentPlaylistId: mocks.setCurrentPlaylistId,
    renamePlaylist: mocks.renamePlaylist,
    setPlaylistIcon: mocks.setPlaylistIcon,
    recentlyCreatedId: null,
    clearRecentlyCreated: mocks.clearRecentlyCreated,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/features/playlists/use-playlist-panel-management', () => ({
  usePlaylistPanelManagement: () => ({ deletePlaylist: mocks.deletePlaylist, movePlaylist: mocks.movePlaylist }),
}));

vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(),
  useConfirm: () => mocks.confirm,
}));

vi.mock('../../../../../../apps/cast/renderer/components/layout/sortable-list', () => ({
  useSortableItem: () => ({ containerRef: () => undefined, containerStyle: {}, isDragging: false, handleProps: {} }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function openMenu() {
  fireEvent.contextMenu(screen.getByText('Sunday'));
}

describe('PlaylistRow icon menu', () => {
  it('lists Change icon directly under Rename', () => {
    render(<PlaylistRow playlist={playlist} />);
    openMenu();

    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(labels.indexOf('Change icon')).toBe(labels.indexOf('Rename') + 1);
  });

  it('saves the chosen icon and closes the picker', async () => {
    mocks.setPlaylistIcon.mockResolvedValue(undefined);
    render(<PlaylistRow playlist={playlist} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change icon' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Church' }));

    expect(mocks.setPlaylistIcon).toHaveBeenCalledWith('pl-1', 'church');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Church' })).toBeNull());
  });

  it('saves null when the default List icon is chosen, and marks the current icon pressed', async () => {
    mocks.setPlaylistIcon.mockResolvedValue(undefined);
    render(<PlaylistRow playlist={{ ...playlist, icon: 'star' }} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change icon' }));

    expect((await screen.findByRole('button', { name: 'Star' })).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'List' }));

    expect(mocks.setPlaylistIcon).toHaveBeenCalledWith('pl-1', null);
  });

  it('leaves the icon inert: clicking the row selects it and opens no picker', () => {
    render(<PlaylistRow playlist={playlist} />);

    fireEvent.click(screen.getByText('Sunday'));

    expect(mocks.setCurrentPlaylistId).toHaveBeenCalledWith('pl-1');
    expect(screen.queryByRole('button', { name: 'Church' })).toBeNull();
  });

  it('keeps the multi-selection menu as it was, without Change icon', () => {
    const second = { ...playlist, id: 'pl-2', name: 'Evening' } as Playlist;
    render(<PlaylistRow playlist={playlist} isMultiSelected actionPlaylists={[playlist, second]} onDeletePlaylists={vi.fn()} onMovePlaylists={vi.fn()} />);
    openMenu();

    expect(screen.queryByRole('menuitem', { name: 'Change icon' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Delete 2 playlists' })).toBeTruthy();
  });
});
