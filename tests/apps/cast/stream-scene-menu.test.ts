import { describe, expect, it, vi } from 'vitest';
import { playlistSceneMenu } from '../../../apps/cast/renderer/screens/stream/scene-menu';

describe('playlist scene actions', () => {
  it('routes scene actions and targets the selected destination playlist', () => {
    const actions = {
      otherPlaylists: [{ id: 'evening', name: 'Evening' }],
      canTransition: true, canDelete: true, onTransition: vi.fn(), onRename: vi.fn(),
      onDuplicate: vi.fn(), onAddToPlaylist: vi.fn(), onRemoveFromPlaylist: vi.fn(), onDelete: vi.fn(),
    };
    const entries = playlistSceneMenu(actions);
    const item = (id: string) => {
      const entry = entries.find((candidate) => 'id' in candidate && candidate.id === id);
      if (!entry || !('id' in entry)) throw new Error('Missing menu item ' + id);
      return entry;
    };
    item('scene.transition').onSelect?.();
    item('scene.rename').onSelect?.();
    item('scene.duplicate').onSelect?.();
    const destination = item('scene.add-to-playlist').children?.[0];
    if (!destination || !('id' in destination)) throw new Error('Missing playlist');
    destination.onSelect?.();
    item('scene.remove-from-playlist').onSelect?.();
    item('scene.delete').onSelect?.();
    expect(actions.onTransition).toHaveBeenCalledOnce();
    expect(actions.onRename).toHaveBeenCalledOnce();
    expect(actions.onDuplicate).toHaveBeenCalledOnce();
    expect(actions.onAddToPlaylist).toHaveBeenCalledWith('evening');
    expect(actions.onRemoveFromPlaylist).toHaveBeenCalledOnce();
    expect(actions.onDelete).toHaveBeenCalledOnce();
  });

  it('disables unavailable transitions, deletion and playlist additions', () => {
    const noop = () => {};
    const entries = playlistSceneMenu({
      otherPlaylists: [], canTransition: false, canDelete: false,
      onTransition: noop, onRename: noop, onDuplicate: noop,
      onAddToPlaylist: noop, onRemoveFromPlaylist: noop, onDelete: noop,
    });
    expect(entries.filter((entry) => 'disabled' in entry && entry.disabled)
      .map((entry) => 'id' in entry ? entry.id : '')).toEqual(['scene.transition', 'scene.add-to-playlist', 'scene.delete']);
  });
});
