import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAYLIST_ID, MAX_PLAYLISTS, addPlaylist, addSceneToPlaylist, choosePlaylist, deletePlaylist, duplicatePlaylist,
  projectWithSceneAdded, projectWithScenesRemoved, readPlaylists, removeSceneFromPlaylist, removeScenesFromPlaylists,
  MAX_PLAYLIST_ICON_LENGTH, renamePlaylist, reorderPlaylist, reorderPlaylistScene, setPlaylistIcon, withPlaylists, type PlaylistHolder, type PlaylistState,
} from '@lumacast/stream-model';

const scenes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const state: PlaylistState = {
  playlists: [{ id: 'p1', name: 'One', sceneIds: ['a', 'b'] }, { id: 'p2', name: 'Two', sceneIds: ['b', 'c'] }],
  activePlaylistId: 'p1',
};

describe('readPlaylists', () => {
  it('reads a project without playlists as one playlist holding every scene', () => {
    expect(readPlaylists({ scenes })).toEqual({
      playlists: [{ id: DEFAULT_PLAYLIST_ID, name: 'Playlist 1', sceneIds: ['a', 'b', 'c'] }],
      activePlaylistId: DEFAULT_PLAYLIST_ID,
    });
  });
  it('drops scenes that no longer exist or repeat, and repairs an unknown active id', () => {
    const read = readPlaylists({ scenes, playlists: [{ id: 'p1', name: 'One', sceneIds: ['a', 'x', 'a', 'c'] }], activePlaylistId: 'gone' });
    expect(read.playlists[0]!.sceneIds).toEqual(['a', 'c']);
    expect(read.activePlaylistId).toBe('p1');
  });
});

describe('playlist edits', () => {
  it('adds a playlist and makes it active, refusing a duplicate id', () => {
    const next = addPlaylist(state, 'p3', '  Third  ');
    expect(next.playlists.at(-1)).toEqual({ id: 'p3', name: 'Third', sceneIds: [] });
    expect(next.activePlaylistId).toBe('p3');
    expect(addPlaylist(state, 'p1', 'Again')).toBe(state);
  });
  it('names an unnamed playlist by position and stops at the maximum', () => {
    expect(addPlaylist(state, 'p3', '  ').playlists.at(-1)!.name).toBe('Playlist 3');
    const full = { ...state, playlists: Array.from({ length: MAX_PLAYLISTS }, (_, i) => ({ id: `q${i}`, name: 'q', sceneIds: [] })) };
    expect(addPlaylist(full, 'extra', 'x')).toBe(full);
  });
  it('renames, ignoring a blank name', () => {
    expect(renamePlaylist(state, 'p2', ' Renamed ').playlists[1]!.name).toBe('Renamed');
    expect(renamePlaylist(state, 'p2', '   ')).toBe(state);
    expect(renamePlaylist(state, 'missing', 'x')).toBe(state);
  });
  it('sets, replaces and clears a playlist icon', () => {
    const set = setPlaylistIcon(state, 'p2', 'church');
    expect(set.playlists[1]!.icon).toBe('church');
    expect(set.playlists[0]).toBe(state.playlists[0]);
    expect(setPlaylistIcon(set, 'p2', 'church')).toBe(set);
    expect(setPlaylistIcon(set, 'p2', 'star').playlists[1]!.icon).toBe('star');
    const cleared = setPlaylistIcon(set, 'p2', null);
    expect(cleared.playlists[1]).toEqual({ id: 'p2', name: 'Two', sceneIds: ['b', 'c'] });
    expect('icon' in cleared.playlists[1]!).toBe(false);
    expect(setPlaylistIcon(state, 'p2', null)).toBe(state);
  });
  it('ignores an unknown playlist, an empty icon and an over-long icon', () => {
    expect(setPlaylistIcon(state, 'missing', 'church')).toBe(state);
    expect(setPlaylistIcon(state, 'p1', '')).toBe(state);
    expect(setPlaylistIcon(state, 'p1', 'x'.repeat(MAX_PLAYLIST_ICON_LENGTH + 1))).toBe(state);
    expect(setPlaylistIcon(state, 'p1', 'x'.repeat(MAX_PLAYLIST_ICON_LENGTH)).playlists[0]!.icon).toHaveLength(MAX_PLAYLIST_ICON_LENGTH);
  });
  it('duplicates keep the icon of the original', () => {
    const withIcon = setPlaylistIcon(state, 'p1', 'church');
    expect(duplicatePlaylist(withIcon, 'p1', 'copy').playlists[1]).toEqual({ id: 'copy', name: 'One Copy', icon: 'church', sceneIds: ['a', 'b'] });
  });
  it('duplicates after the original with the same scenes and activates the copy', () => {
    const next = duplicatePlaylist(state, 'p1', 'copy');
    expect(next.playlists.map((playlist) => playlist.id)).toEqual(['p1', 'copy', 'p2']);
    expect(next.playlists[1]).toEqual({ id: 'copy', name: 'One Copy', sceneIds: ['a', 'b'] });
    expect(next.playlists[1]!.sceneIds).not.toBe(state.playlists[0]!.sceneIds);
    expect(next.activePlaylistId).toBe('copy');
  });
  it('deletes a playlist, moves the active choice to a neighbour and never deletes the last one', () => {
    const next = deletePlaylist(state, 'p1');
    expect(next.playlists.map((playlist) => playlist.id)).toEqual(['p2']);
    expect(next.activePlaylistId).toBe('p2');
    expect(deletePlaylist(next, 'p2')).toBe(next);
    expect(deletePlaylist(state, 'missing')).toBe(state);
    expect(deletePlaylist({ ...state, activePlaylistId: 'p2' }, 'p1').activePlaylistId).toBe('p2');
  });
  it('chooses the active playlist', () => {
    expect(choosePlaylist(state, 'p2').activePlaylistId).toBe('p2');
    expect(choosePlaylist(state, 'p1')).toBe(state);
    expect(choosePlaylist(state, 'missing')).toBe(state);
  });
  it('moves a playlist and keeps the active one', () => {
    const moved = reorderPlaylist(state, 'p1', 9);
    expect(moved.playlists.map((playlist) => playlist.id)).toEqual(['p2', 'p1']);
    expect(moved.activePlaylistId).toBe('p1');
    expect(reorderPlaylist(state, 'p1', 0)).toBe(state);
    expect(reorderPlaylist(state, 'missing', 0)).toBe(state);
  });
  it('adds, removes and reorders scenes inside one playlist only', () => {
    const added = addSceneToPlaylist(state, 'p1', 'c', 0);
    expect(added.playlists[0]!.sceneIds).toEqual(['c', 'a', 'b']);
    expect(added.playlists[1]).toBe(state.playlists[1]);
    expect(addSceneToPlaylist(state, 'p1', 'a')).toBe(state);
    expect(removeSceneFromPlaylist(state, 'p1', 'a').playlists[0]!.sceneIds).toEqual(['b']);
    expect(removeSceneFromPlaylist(state, 'p1', 'c')).toBe(state);
    expect(reorderPlaylistScene(added, 'p1', 'c', 99).playlists[0]!.sceneIds).toEqual(['a', 'b', 'c']);
    expect(reorderPlaylistScene(state, 'p1', 'a', 0)).toBe(state);
    expect(reorderPlaylistScene(state, 'p1', 'zzz', 0)).toBe(state);
  });
  it('drops deleted scenes from every playlist and keeps the playlists', () => {
    const next = removeScenesFromPlaylists(state, ['b']);
    expect(next.playlists.map((playlist) => playlist.sceneIds)).toEqual([['a'], ['c']]);
    expect(removeScenesFromPlaylists(state, ['x'])).toBe(state);
  });
});

describe('project updates', () => {
  const base: PlaylistHolder = { scenes: [...scenes, { id: 'd' }], playlists: state.playlists, activePlaylistId: 'p2' };
  it('puts a new scene in the active playlist, after a given scene when it is there', () => {
    expect(projectWithSceneAdded(base, 'd').playlists![1]!.sceneIds).toEqual(['b', 'c', 'd']);
    expect(projectWithSceneAdded(base, 'd', 'b').playlists![1]!.sceneIds).toEqual(['b', 'd', 'c']);
    expect(projectWithSceneAdded(base, 'd', 'a').playlists![1]!.sceneIds).toEqual(['b', 'c', 'd']);
  });
  it('leaves a project without playlists alone: it already reads every scene', () => {
    const plain: PlaylistHolder = { scenes };
    expect(projectWithSceneAdded(plain, 'z')).toBe(plain);
    expect(projectWithScenesRemoved(plain, ['a'])).toBe(plain);
  });
  it('removes deleted scenes from every playlist and keeps the other fields', () => {
    const next = projectWithScenesRemoved(base, ['b']);
    expect(next.playlists!.map((playlist) => playlist.sceneIds)).toEqual([['a'], ['c']]);
    expect(next.activePlaylistId).toBe('p2');
    expect(projectWithScenesRemoved(base, ['d'])).toBe(base);
  });
  it('writes edited playlists back', () => {
    const next = withPlaylists<PlaylistHolder>({ scenes }, choosePlaylist(state, 'p2'));
    expect(next.activePlaylistId).toBe('p2');
    expect(next.playlists).toBe(state.playlists);
  });
});
