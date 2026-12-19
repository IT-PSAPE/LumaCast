import { useCallback, useMemo } from 'react';
import {
  addPlaylist, addSceneToPlaylist, choosePlaylist, deletePlaylist, duplicatePlaylist, readPlaylists, removeSceneFromPlaylist,
  renamePlaylist, reorderPlaylist, reorderPlaylistScene, setPlaylistIcon, withPlaylists,
  type PlaylistState, type StreamPlaylist, type StreamProject, type StreamScene,
} from '@lumacast/stream-model';

export interface UsePlaylistsParams {
  project: StreamProject | null;
  setProjectValue: (update: (current: StreamProject) => StreamProject) => void;
}

export interface UsePlaylistsResult {
  playlists: StreamPlaylist[];
  activePlaylist: StreamPlaylist;
  activePlaylistId: string;
  /** The scenes of the active playlist, in playlist order. */
  activeScenes: StreamScene[];
  /** Scenes of any playlist, in its order. */
  scenesOf: (playlistId: string) => StreamScene[];
  /** Creates an empty playlist, makes it active and returns its id. */
  addPlaylist: (name?: string) => string;
  renamePlaylist: (playlistId: string, name: string) => void;
  /** Sets a playlist's icon (a kebab-case icon name), or clears it back to the default with null. */
  setPlaylistIcon: (playlistId: string, icon: string | null) => void;
  /** Copies a playlist (same scenes, not copied scenes), makes the copy active and returns its id. */
  duplicatePlaylist: (playlistId: string) => string;
  /** Removes a playlist and keeps its scenes. The last playlist is never removed. */
  deletePlaylist: (playlistId: string) => void;
  choosePlaylist: (playlistId: string) => void;
  /** Moves a playlist to a position in the list. */
  reorderPlaylist: (playlistId: string, index: number) => void;
  /** Adds a scene to a playlist (default: the active one) at `index` (default: the end). */
  addSceneToPlaylist: (sceneId: string, playlistId?: string, index?: number) => void;
  removeSceneFromPlaylist: (sceneId: string, playlistId?: string) => void;
  reorderPlaylistScene: (sceneId: string, index: number, playlistId?: string) => void;
}

/**
 * Playlists of the previewed project: named, ordered lists of scenes. Scenes stay in the project's scene list; a
 * project without stored playlists reads as one playlist holding every scene, and its first edit stores them.
 * Adding and deleting scenes keeps playlists in step inside the scenes feature.
 */
export function usePlaylists({ project, setProjectValue }: UsePlaylistsParams): UsePlaylistsResult {
  const scenes = project?.scenes;
  const storedPlaylists = project?.playlists;
  const storedActiveId = project?.activePlaylistId;
  const state = useMemo(() => readPlaylists({ scenes: scenes ?? [], playlists: storedPlaylists, activePlaylistId: storedActiveId }),
    [scenes, storedPlaylists, storedActiveId]);
  const activePlaylist = state.playlists.find((playlist) => playlist.id === state.activePlaylistId)!;

  const scenesById = useMemo(() => new Map((scenes ?? []).map((scene) => [scene.id, scene])), [scenes]);
  const scenesOf = useCallback((playlistId: string) => (state.playlists.find((playlist) => playlist.id === playlistId)?.sceneIds ?? [])
    .map((id) => scenesById.get(id)).filter((scene): scene is StreamScene => scene !== undefined), [state, scenesById]);

  /** Applies a pure edit to the latest project, so rapid edits never act on a stale copy. */
  const edit = useCallback((change: (current: PlaylistState) => PlaylistState) => {
    setProjectValue((current) => {
      const before = readPlaylists(current);
      const after = change(before);
      return after === before ? current : withPlaylists(current, after);
    });
  }, [setProjectValue]);

  return {
    playlists: state.playlists,
    activePlaylist,
    activePlaylistId: state.activePlaylistId,
    activeScenes: scenesOf(state.activePlaylistId),
    scenesOf,
    addPlaylist: (name = '') => {
      const id = crypto.randomUUID();
      edit((current) => addPlaylist(current, id, name));
      return id;
    },
    renamePlaylist: (playlistId, name) => edit((current) => renamePlaylist(current, playlistId, name)),
    setPlaylistIcon: (playlistId, icon) => edit((current) => setPlaylistIcon(current, playlistId, icon)),
    duplicatePlaylist: (playlistId) => {
      const id = crypto.randomUUID();
      edit((current) => duplicatePlaylist(current, playlistId, id));
      return id;
    },
    deletePlaylist: (playlistId) => edit((current) => deletePlaylist(current, playlistId)),
    choosePlaylist: (playlistId) => edit((current) => choosePlaylist(current, playlistId)),
    reorderPlaylist: (playlistId, index) => edit((current) => reorderPlaylist(current, playlistId, index)),
    addSceneToPlaylist: (sceneId, playlistId, index) => edit((current) => addSceneToPlaylist(current, playlistId ?? current.activePlaylistId, sceneId, index)),
    removeSceneFromPlaylist: (sceneId, playlistId) => edit((current) => removeSceneFromPlaylist(current, playlistId ?? current.activePlaylistId, sceneId)),
    reorderPlaylistScene: (sceneId, index, playlistId) => edit((current) => reorderPlaylistScene(current, playlistId ?? current.activePlaylistId, sceneId, index)),
  };
}
