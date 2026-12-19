import { useEffect, useRef, useState } from 'react';
import type { Playlist } from '@lumacast/composition';
import { useNavigation } from '@renderer/contexts/navigation-context';
import { usePlaylistPanelManagement } from './use-playlist-panel-management';
import { RenameField, type RenameFieldHandle } from '@renderer/components/form/rename-field';
import { ContextMenu, ListRow, useContextMenuTrigger, useConfirm, type ListRowSurfaceProps } from '@lumacast/ui';
import { useSortableItem } from '@renderer/components/layout/sortable-list';
import { PlaylistIcon } from '@renderer/components/display/playlist-icon';
import { PlaylistIconPicker } from '@renderer/components/overlays/playlist-icon-picker';
import type { PlaylistSelectionProps } from './row-selection-props';
import { handleCollectionItemShortcut } from '@renderer/utils/collection-shortcuts';

export function PlaylistRowBody({
  playlist,
  isMultiSelected = false,
  actionPlaylists,
  onSelectionClick,
  onDeletePlaylists,
  onMovePlaylists,
}: PlaylistSelectionProps & {
  playlist: Playlist;
  actionPlaylists?: Playlist[];
  onDeletePlaylists?: (playlists: readonly Playlist[]) => void | Promise<void>;
  onMovePlaylists?: (playlists: readonly Playlist[], direction: 'up' | 'down') => void | Promise<void>;
}) {
  const { currentPlaylistId, setCurrentPlaylistId, renamePlaylist, setPlaylistIcon, recentlyCreatedId, clearRecentlyCreated } = useNavigation();
  const { deletePlaylist, movePlaylist } = usePlaylistPanelManagement();
  const confirm = useConfirm();
  const renameRef = useRef<RenameFieldHandle>(null);
  const iconRef = useRef<HTMLSpanElement>(null);
  // The picker is open while it has an anchor: the row's icon, captured when "Change icon" is chosen.
  const [iconAnchor, setIconAnchor] = useState<HTMLElement | null>(null);
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger();
  const { containerRef, containerStyle, handleProps } = useSortableItem(playlist.id);

  const isSelected = playlist.id === currentPlaylistId;
  const isEditing = playlist.id === recentlyCreatedId;
  const targets = actionPlaylists?.length ? actionPlaylists : [playlist];
  const isGroup = targets.length > 1;

  useEffect(() => {
    if (isEditing) renameRef.current?.startEditing();
  }, [isEditing]);

  function handleRename(name: string) {
    // renamePlaylist rejects when the playlist no longer exists (#214), which
    // a rename field commit can race with a concurrent delete. mutatePatch has
    // already reported the failure, so absorb the rethrow here.
    void renamePlaylist(playlist.id, name).catch(() => undefined);
    clearRecentlyCreated();
  }

  function handleSelect(event: React.MouseEvent<HTMLElement>) {
    if (onSelectionClick?.(playlist.id, event)) return;
    setCurrentPlaylistId(playlist.id);
  }

  async function handleDelete() {
    const ok = await confirm({
      title: `Delete "${playlist.name}"?`,
      description: 'All entries and separators in this playlist will be removed. This action cannot be undone.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (ok) await deletePlaylist(playlist.id).catch(() => undefined);
  }

  return (
    <>
      {/* The wrapper only positions the row for dnd-kit; the ListRow surface is the single tab stop and carries every handler. */}
      <div ref={containerRef} style={containerStyle}>
        <ListRow
          density="compact"
          selected={isSelected || isMultiSelected}
          onClick={handleSelect}
          surfaceRef={triggerRef}
          surfaceProps={{
            ...(handleProps as ListRowSurfaceProps),
            ...triggerHandlers,
            'aria-current': isSelected ? 'true' : 'false',
            'data-playlist-id': playlist.id,
            'data-shortcut-id': playlist.id,
            onKeyDown: (event) => {
              if (handleCollectionItemShortcut(event, {
                onToggle: () => { onSelectionClick?.(playlist.id, { ctrlKey: true }); },
                onRename: () => renameRef.current?.startEditing(),
              })) return;
              // Space lifts the row (dnd-kit); Enter stays the ListRow's select.
              if (event.key === ' ' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.target === event.currentTarget) {
                (handleProps.onKeyDown as ListRowSurfaceProps['onKeyDown'])?.(event);
              }
              triggerHandlers.onKeyDown(event);
            },
            className: 'cursor-grab active:cursor-grabbing',
          }}
        >
          <ListRow.Leading><span ref={iconRef} className="inline-flex"><PlaylistIcon icon={playlist.icon} /></span></ListRow.Leading>
          <ListRow.Content><RenameField ref={renameRef} value={playlist.name} onValueChange={handleRename} className="text-label-sm" /></ListRow.Content>
        </ListRow>
      </div>
      <ContextMenu.Portal>
        <ContextMenu.Menu>
          {isGroup ? (
            <>
              <ContextMenu.Item onSelect={() => { void onMovePlaylists?.(targets, 'up'); }}>Move up</ContextMenu.Item>
              <ContextMenu.Item onSelect={() => { void onMovePlaylists?.(targets, 'down'); }}>Move down</ContextMenu.Item>
              <ContextMenu.Separator />
              <ContextMenu.Item variant="destructive" onSelect={() => { void onDeletePlaylists?.(targets); }}>
                Delete {targets.length} playlists
              </ContextMenu.Item>
            </>
          ) : (
            <>
              <ContextMenu.Item onSelect={() => { void movePlaylist(playlist.id, 'up').catch(() => undefined); }}>Move up</ContextMenu.Item>
              <ContextMenu.Item onSelect={() => { void movePlaylist(playlist.id, 'down').catch(() => undefined); }}>Move down</ContextMenu.Item>
              <ContextMenu.Separator />
              <ContextMenu.Item onSelect={() => { renameRef.current?.startEditing(); }}>Rename</ContextMenu.Item>
              <ContextMenu.Item onSelect={() => setIconAnchor(iconRef.current)}>Change icon</ContextMenu.Item>
              <ContextMenu.Item variant="destructive" onSelect={() => { void handleDelete(); }}>Delete</ContextMenu.Item>
            </>
          )}
        </ContextMenu.Menu>
      </ContextMenu.Portal>
      <PlaylistIconPicker
        open={iconAnchor !== null}
        anchor={iconAnchor}
        icon={playlist.icon}
        onOpenChange={(open) => { if (!open) setIconAnchor(null); }}
        onSelect={(icon) => { void setPlaylistIcon(playlist.id, icon).catch(() => undefined); }}
      />
    </>
  );
}
