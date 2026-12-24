import type { MenuEntry } from '@lumacast/ui';

export interface SceneMenuActions {
  /** Playlists a scene can be added to, other than the one it is shown in. */
  otherPlaylists: ReadonlyArray<{ id: string; name: string }>;
  canTransition: boolean;
  /** Opens the scene editor. Left out with Studio Mode on, where a scene is edited in Preview. */
  onEdit?: () => void;
  canDelete: boolean;
  onTransition: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onAddToPlaylist: (playlistId: string) => void;
  onRemoveFromPlaylist: () => void;
  onDelete: () => void;
}

/** The menu of a scene in the playlist's scene list. */
export function playlistSceneMenu(actions: SceneMenuActions): MenuEntry[] {
  return [
    ...(actions.onEdit ? [{ id: 'scene.edit', label: 'Edit', onSelect: actions.onEdit }] : []),
    { id: 'scene.transition', label: 'Transition', disabled: !actions.canTransition, onSelect: actions.onTransition },
    { id: 'scene.rename', label: 'Rename', onSelect: actions.onRename },
    { id: 'scene.duplicate', label: 'Duplicate', onSelect: actions.onDuplicate },
    {
      id: 'scene.add-to-playlist',
      label: 'Add to playlist…',
      disabled: actions.otherPlaylists.length === 0,
      children: actions.otherPlaylists.map((playlist) => ({ id: `scene.add-to.${playlist.id}`, label: playlist.name, onSelect: () => actions.onAddToPlaylist(playlist.id) })),
    },
    { id: 'scene.remove-from-playlist', label: 'Remove from playlist', onSelect: actions.onRemoveFromPlaylist },
    { separator: true },
    { id: 'scene.delete', label: 'Delete scene', danger: true, disabled: !actions.canDelete, onSelect: actions.onDelete },
  ];
}
