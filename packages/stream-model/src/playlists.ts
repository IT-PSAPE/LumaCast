// Stream playlists: named, ordered lists of scene ids. Scenes themselves stay in `project.scenes` (the library); a
// playlist only orders a subset of them. Pure helpers, no React or Electron. A project without playlists reads as one
// playlist holding every scene, so old projects need no migration.

export interface StreamPlaylist {
  id: string;
  name: string;
  /** Kebab-case icon name (a Phosphor icon id); absent means the default list icon. */
  icon?: string;
  sceneIds: string[];
}

/** The playlist-related slice of a project. */
export interface PlaylistHolder {
  scenes: ReadonlyArray<{ id: string }>;
  playlists?: StreamPlaylist[];
  activePlaylistId?: string;
}

export interface PlaylistState {
  playlists: StreamPlaylist[];
  activePlaylistId: string;
}

export const DEFAULT_PLAYLIST_ID = 'default-playlist';
export const DEFAULT_PLAYLIST_NAME = 'Playlist 1';
export const MAX_PLAYLISTS = 100;
export const MAX_PLAYLIST_NAME_LENGTH = 80;
export const MAX_PLAYLIST_ICON_LENGTH = 64;

function cleanName(name: string, fallback: string): string {
  return name.trim().slice(0, MAX_PLAYLIST_NAME_LENGTH) || fallback;
}

/**
 * The playlists of a project. Without stored playlists: one playlist holding every scene. Scene ids that no longer
 * exist or repeat inside a playlist are dropped, and an unknown active id falls back to the first playlist.
 */
export function readPlaylists(project: PlaylistHolder): PlaylistState {
  const sceneIds = new Set(project.scenes.map((scene) => scene.id));
  const stored = project.playlists;
  if (!stored || stored.length === 0) {
    return {
      playlists: [{ id: DEFAULT_PLAYLIST_ID, name: DEFAULT_PLAYLIST_NAME, sceneIds: project.scenes.map((scene) => scene.id) }],
      activePlaylistId: DEFAULT_PLAYLIST_ID,
    };
  }
  const playlists = stored.map((playlist) => ({
    ...playlist,
    sceneIds: Array.from(new Set(playlist.sceneIds)).filter((id) => sceneIds.has(id)),
  }));
  const activePlaylistId = playlists.some((playlist) => playlist.id === project.activePlaylistId) ? project.activePlaylistId! : playlists[0]!.id;
  return { playlists, activePlaylistId };
}

/** Writes edited playlists back onto a project. */
export function withPlaylists<T extends PlaylistHolder>(project: T, state: PlaylistState): T {
  return { ...project, playlists: state.playlists, activePlaylistId: state.activePlaylistId };
}

function mapPlaylist(state: PlaylistState, id: string, update: (playlist: StreamPlaylist) => StreamPlaylist): PlaylistState {
  const current = state.playlists.find((playlist) => playlist.id === id);
  if (!current) return state;
  const next = update(current);
  return next === current ? state : { ...state, playlists: state.playlists.map((playlist) => playlist === current ? next : playlist) };
}

export function addPlaylist(state: PlaylistState, id: string, name: string, sceneIds: readonly string[] = []): PlaylistState {
  if (state.playlists.length >= MAX_PLAYLISTS || state.playlists.some((playlist) => playlist.id === id)) return state;
  const playlist: StreamPlaylist = { id, name: cleanName(name, `Playlist ${state.playlists.length + 1}`), sceneIds: Array.from(new Set(sceneIds)) };
  return { playlists: [...state.playlists, playlist], activePlaylistId: id };
}

export function renamePlaylist(state: PlaylistState, id: string, name: string): PlaylistState {
  const trimmed = name.trim().slice(0, MAX_PLAYLIST_NAME_LENGTH);
  if (!trimmed) return state;
  return mapPlaylist(state, id, (playlist) => playlist.name === trimmed ? playlist : { ...playlist, name: trimmed });
}

/** Sets a playlist's icon; null (or an empty or over-long name) clears it back to the default. Unknown playlists and no-ops return the same state. */
export function setPlaylistIcon(state: PlaylistState, id: string, icon: string | null): PlaylistState {
  const next = icon !== null && icon.length > 0 && icon.length <= MAX_PLAYLIST_ICON_LENGTH ? icon : undefined;
  return mapPlaylist(state, id, (playlist) => {
    if (playlist.icon === next) return playlist;
    const { icon: _previous, ...rest } = playlist;
    return next === undefined ? rest : { ...rest, icon: next };
  });
}

/** A copy placed right after the original and made active. It lists the same scenes: scenes are shared, not copied. */
export function duplicatePlaylist(state: PlaylistState, id: string, newId: string): PlaylistState {
  const index = state.playlists.findIndex((playlist) => playlist.id === id);
  if (index === -1 || state.playlists.length >= MAX_PLAYLISTS || state.playlists.some((playlist) => playlist.id === newId)) return state;
  const original = state.playlists[index]!;
  const copy: StreamPlaylist = {
    id: newId,
    name: `${original.name} Copy`.slice(0, MAX_PLAYLIST_NAME_LENGTH),
    ...(original.icon ? { icon: original.icon } : {}),
    sceneIds: [...original.sceneIds],
  };
  const playlists = [...state.playlists];
  playlists.splice(index + 1, 0, copy);
  return { playlists, activePlaylistId: newId };
}

/** Removes a playlist, never its scenes. The last playlist cannot be deleted. The active one falls to its neighbour. */
export function deletePlaylist(state: PlaylistState, id: string): PlaylistState {
  const index = state.playlists.findIndex((playlist) => playlist.id === id);
  if (index === -1 || state.playlists.length <= 1) return state;
  const playlists = state.playlists.filter((playlist) => playlist.id !== id);
  const activePlaylistId = state.activePlaylistId === id ? playlists[Math.min(index, playlists.length - 1)]!.id : state.activePlaylistId;
  return { playlists, activePlaylistId };
}

export function choosePlaylist(state: PlaylistState, id: string): PlaylistState {
  return state.activePlaylistId === id || !state.playlists.some((playlist) => playlist.id === id) ? state : { ...state, activePlaylistId: id };
}

/** Moves a playlist to `index`, clamped to the list. An unknown playlist or a no-op move returns the same state. */
export function reorderPlaylist(state: PlaylistState, id: string, index: number): PlaylistState {
  const from = state.playlists.findIndex((playlist) => playlist.id === id);
  if (from === -1) return state;
  const target = Math.min(Math.max(index, 0), state.playlists.length - 1);
  if (target === from) return state;
  const playlists = [...state.playlists];
  playlists.splice(target, 0, ...playlists.splice(from, 1));
  return { ...state, playlists };
}

/** Adds a scene to a playlist at `index` (default: the end). A scene already in the playlist is not added twice. */
export function addSceneToPlaylist(state: PlaylistState, playlistId: string, sceneId: string, index?: number): PlaylistState {
  return mapPlaylist(state, playlistId, (playlist) => {
    if (playlist.sceneIds.includes(sceneId)) return playlist;
    const sceneIds = [...playlist.sceneIds];
    sceneIds.splice(index === undefined ? sceneIds.length : Math.min(Math.max(index, 0), sceneIds.length), 0, sceneId);
    return { ...playlist, sceneIds };
  });
}

export function removeSceneFromPlaylist(state: PlaylistState, playlistId: string, sceneId: string): PlaylistState {
  return mapPlaylist(state, playlistId, (playlist) => playlist.sceneIds.includes(sceneId)
    ? { ...playlist, sceneIds: playlist.sceneIds.filter((id) => id !== sceneId) } : playlist);
}

/** Moves a scene inside a playlist to `index`, clamped to the list. Unknown scenes and no-op moves return the same state. */
export function reorderPlaylistScene(state: PlaylistState, playlistId: string, sceneId: string, index: number): PlaylistState {
  return mapPlaylist(state, playlistId, (playlist) => {
    const from = playlist.sceneIds.indexOf(sceneId);
    if (from === -1) return playlist;
    const target = Math.min(Math.max(index, 0), playlist.sceneIds.length - 1);
    if (target === from) return playlist;
    const sceneIds = [...playlist.sceneIds];
    sceneIds.splice(from, 1);
    sceneIds.splice(target, 0, sceneId);
    return { ...playlist, sceneIds };
  });
}

/** Drops scenes from every playlist (scene deleted). */
export function removeScenesFromPlaylists(state: PlaylistState, sceneIds: Iterable<string>): PlaylistState {
  const removed = new Set(sceneIds);
  if (removed.size === 0) return state;
  let changed = false;
  const playlists = state.playlists.map((playlist) => {
    if (!playlist.sceneIds.some((id) => removed.has(id))) return playlist;
    changed = true;
    return { ...playlist, sceneIds: playlist.sceneIds.filter((id) => !removed.has(id)) };
  });
  return changed ? { ...state, playlists } : state;
}

/**
 * Project update for a new scene: it joins the active playlist, after `afterSceneId` when that scene is there. A
 * project without stored playlists already reads every scene, so it is returned unchanged.
 */
export function projectWithSceneAdded<T extends PlaylistHolder>(project: T, sceneId: string, afterSceneId?: string): T {
  if (!project.playlists || project.playlists.length === 0) return project;
  const state = readPlaylists(project);
  const active = state.playlists.find((playlist) => playlist.id === state.activePlaylistId)!;
  const after = afterSceneId === undefined ? -1 : active.sceneIds.indexOf(afterSceneId);
  return withPlaylists(project, addSceneToPlaylist(state, state.activePlaylistId, sceneId, after === -1 ? undefined : after + 1));
}

/** Project update for deleted scenes: they leave every playlist, and the playlists themselves stay. */
export function projectWithScenesRemoved<T extends PlaylistHolder>(project: T, sceneIds: Iterable<string>): T {
  if (!project.playlists || project.playlists.length === 0) return project;
  const removed = new Set(sceneIds);
  if (!project.playlists.some((playlist) => playlist.sceneIds.some((id) => removed.has(id)))) return project;
  return withPlaylists(project, removeScenesFromPlaylists(readPlaylists(project), removed));
}
