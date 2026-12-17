import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultProject, type StreamProject } from '@lumacast/stream-model';
import { usePlaylists } from '../../../../packages/stream-studio/src/features/playlists';

afterEach(cleanup);

function setup(initial?: StreamProject) {
  const start = initial ?? { ...createDefaultProject('win32'), scenes: ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase(), sources: [] })), activeSceneId: 'a', liveSceneId: 'a' };
  return renderHook(() => {
    const [project, setProject] = useState<StreamProject | null>(start);
    const playlists = usePlaylists({ project, setProjectValue: (update) => setProject((current) => current ? update(current) : current) });
    return { project, playlists };
  });
}

describe('usePlaylists', () => {
  it('reads a project without playlists as one playlist holding every scene, and stores nothing yet', () => {
    const { result } = setup();
    expect(result.current.playlists.playlists).toHaveLength(1);
    expect(result.current.playlists.activeScenes.map((scene) => scene.id)).toEqual(['a', 'b', 'c']);
    expect(result.current.project && 'playlists' in result.current.project).toBe(false);
    act(() => result.current.playlists.choosePlaylist(result.current.playlists.activePlaylistId));
    expect(result.current.project && 'playlists' in result.current.project).toBe(false);
  });

  it('adds, renames, chooses and duplicates playlists', () => {
    const { result } = setup();
    let id = '';
    act(() => { id = result.current.playlists.addPlaylist('Show'); });
    expect(result.current.playlists.activePlaylistId).toBe(id);
    expect(result.current.playlists.playlists.map((playlist) => playlist.name)).toEqual(['Playlist 1', 'Show']);
    act(() => result.current.playlists.renamePlaylist(id, 'Main'));
    expect(result.current.playlists.activePlaylist.name).toBe('Main');
    act(() => result.current.playlists.choosePlaylist(result.current.playlists.playlists[0]!.id));
    expect(result.current.playlists.activePlaylist.name).toBe('Playlist 1');
    let copy = '';
    act(() => { copy = result.current.playlists.duplicatePlaylist(result.current.playlists.playlists[0]!.id); });
    expect(result.current.playlists.activePlaylistId).toBe(copy);
    expect(result.current.playlists.activePlaylist.sceneIds).toEqual(['a', 'b', 'c']);
    expect(result.current.project?.scenes).toHaveLength(3);
  });

  it('sets and clears a playlist icon, and a duplicate keeps it', () => {
    const { result } = setup();
    const firstId = result.current.playlists.playlists[0]!.id;
    act(() => result.current.playlists.setPlaylistIcon(firstId, 'church'));
    expect(result.current.playlists.playlists[0]!.icon).toBe('church');
    let copy = '';
    act(() => { copy = result.current.playlists.duplicatePlaylist(firstId); });
    expect(result.current.playlists.playlists.find((playlist) => playlist.id === copy)?.icon).toBe('church');
    act(() => result.current.playlists.setPlaylistIcon(firstId, null));
    expect(result.current.playlists.playlists[0]!.icon).toBeUndefined();
  });

  it('deletes a playlist but keeps its scenes, and refuses to delete the last one', () => {
    const { result } = setup();
    act(() => { result.current.playlists.addPlaylist('Show'); });
    act(() => result.current.playlists.addSceneToPlaylist('b'));
    const [first, second] = result.current.playlists.playlists;
    act(() => result.current.playlists.deletePlaylist(second!.id));
    expect(result.current.playlists.playlists.map((playlist) => playlist.id)).toEqual([first!.id]);
    expect(result.current.project?.scenes.map((scene) => scene.id)).toEqual(['a', 'b', 'c']);
    act(() => result.current.playlists.deletePlaylist(first!.id));
    expect(result.current.playlists.playlists).toHaveLength(1);
  });

  it('adds, removes and reorders scenes in a playlist without touching the scene library order', () => {
    const { result } = setup();
    act(() => { result.current.playlists.addPlaylist('Show'); });
    act(() => { result.current.playlists.addSceneToPlaylist('c'); result.current.playlists.addSceneToPlaylist('a'); result.current.playlists.addSceneToPlaylist('b', undefined, 0); });
    expect(result.current.playlists.activeScenes.map((scene) => scene.id)).toEqual(['b', 'c', 'a']);
    act(() => result.current.playlists.reorderPlaylistScene('a', 0));
    expect(result.current.playlists.activeScenes.map((scene) => scene.id)).toEqual(['a', 'b', 'c']);
    act(() => result.current.playlists.removeSceneFromPlaylist('b'));
    expect(result.current.playlists.activeScenes.map((scene) => scene.id)).toEqual(['a', 'c']);
    expect(result.current.project?.scenes.map((scene) => scene.id)).toEqual(['a', 'b', 'c']);
  });

  it('applies rapid edits to the latest project, not a stale copy', () => {
    const { result } = setup();
    act(() => {
      const id = result.current.playlists.addPlaylist('One');
      result.current.playlists.addSceneToPlaylist('a', id);
      result.current.playlists.addSceneToPlaylist('c', id);
    });
    expect(result.current.playlists.activeScenes.map((scene) => scene.id)).toEqual(['a', 'c']);
  });
});
