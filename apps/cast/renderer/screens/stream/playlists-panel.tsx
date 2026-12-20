import { useEffect, useRef, useState } from 'react';
import { MONITOR_LABELS, MONITOR_TONES, useWorkbenchContext, type MonitorKind } from '@lumacast/stream-studio';
import { Button, ContextMenu, ListRow, Panel, ScrollArea, StatusDot, useConfirm, useContextMenuTrigger, type ListRowSurfaceProps, Plus } from '@lumacast/ui';
import { PlaylistIcon } from '@renderer/components/display/playlist-icon';
import { PlaylistIconPicker } from '@renderer/components/overlays/playlist-icon-picker';
import { RenameField, type RenameFieldHandle } from '@renderer/components/form/rename-field';
import { SortableList, useSortableItem, useSortableOrder, type SortableOrderCommit } from '@renderer/components/layout/sortable-list';
import { useSceneStatuses } from './scene-status';
import { moveStreamRowFocus, useStreamRowShortcuts } from './stream-shortcuts';

interface PlaylistEntry { id: string; name: string; icon?: string; sceneIds: readonly string[] }

const playlistId = (playlist: PlaylistEntry) => playlist.id;

/** Inside the ContextMenu.Root, which the trigger hook needs to find. */
function PlaylistRowSurface({ playlist, selected, monitors, renameRef, iconRef, dragProps, onChoose, onRename, onEditingDone, onDuplicate }: {
  playlist: PlaylistEntry;
  selected: boolean;
  monitors: readonly MonitorKind[];
  renameRef: React.RefObject<RenameFieldHandle | null>;
  iconRef: React.RefObject<HTMLSpanElement | null>;
  dragProps: ReturnType<typeof useSortableItem>['handleProps'];
  onChoose: () => void;
  onRename: (name: string) => void;
  onEditingDone: () => void;
  onDuplicate: () => void;
}) {
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger();
  const shortcuts = useStreamRowShortcuts('playlist', playlist.id, () => renameRef.current?.startEditing(), { duplicate: onDuplicate, lift: dragProps.onKeyDown as ListRowSurfaceProps['onKeyDown'] });
  return (
    <ListRow density="compact" selected={selected} onClick={onChoose} surfaceRef={triggerRef} surfaceProps={{
      ...(dragProps as ListRowSurfaceProps),
      ...triggerHandlers,
      ...shortcuts,
      onKeyDown: (event) => {
        shortcuts.onKeyDown(event);
        if (!event.defaultPrevented && event.target === event.currentTarget) triggerHandlers.onKeyDown(event);
      },
    }}>
      <ListRow.Leading><span ref={iconRef} className="inline-flex"><PlaylistIcon icon={playlist.icon} /></span></ListRow.Leading>
      <ListRow.Content>
        <RenameField
          ref={renameRef}
          value={playlist.name}
          label={`Rename playlist ${playlist.name}`}
          className="text-label-sm"
          onValueChange={(name) => { onRename(name); onEditingDone(); }}
        />
      </ListRow.Content>
      {monitors.length > 0 && (
        <ListRow.Trailing className="pr-1">
          {monitors.map((monitor) => <StatusDot key={monitor} tone={MONITOR_TONES[monitor]} size="md" label={`In ${MONITOR_LABELS[monitor]}`} />)}
        </ListRow.Trailing>
      )}
    </ListRow>
  );
}

function PlaylistRowItem({ playlist, selected, monitors, editing, canDelete, onChoose, onMove, onRename, onSetIcon, onEditingDone, onDuplicate, onDelete }: {
  playlist: PlaylistEntry;
  selected: boolean;
  /** The monitors showing one of this playlist's scenes. */
  monitors: readonly MonitorKind[];
  editing: boolean;
  canDelete: boolean;
  onChoose: () => void;
  onMove: (offset: -1 | 1) => void;
  onRename: (name: string) => void;
  onSetIcon: (icon: string | null) => void;
  onEditingDone: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const renameRef = useRef<RenameFieldHandle>(null);
  const iconRef = useRef<HTMLSpanElement>(null);
  // The picker is open while it has an anchor: the row's icon, captured when "Change icon" is chosen.
  const [iconAnchor, setIconAnchor] = useState<HTMLElement | null>(null);
  const { containerRef, containerStyle, handleProps } = useSortableItem(playlist.id);

  useEffect(() => {
    if (editing) renameRef.current?.startEditing();
  }, [editing]);

  return (
    <div ref={containerRef} style={containerStyle}>
      <ContextMenu.Root>
        <PlaylistRowSurface playlist={playlist} selected={selected} monitors={monitors} renameRef={renameRef} iconRef={iconRef} dragProps={handleProps} onChoose={onChoose} onRename={onRename} onEditingDone={onEditingDone} onDuplicate={onDuplicate} />
        <ContextMenu.Portal>
          <ContextMenu.Menu>
            <ContextMenu.Item onSelect={() => onMove(-1)}>Move up</ContextMenu.Item>
            <ContextMenu.Item onSelect={() => onMove(1)}>Move down</ContextMenu.Item>
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={() => renameRef.current?.startEditing()}>Rename</ContextMenu.Item>
            <ContextMenu.Item onSelect={() => setIconAnchor(iconRef.current)}>Change icon</ContextMenu.Item>
            <ContextMenu.Item onSelect={onDuplicate}>Duplicate</ContextMenu.Item>
            <ContextMenu.Separator />
            <ContextMenu.Item variant="destructive" disabled={!canDelete} onSelect={onDelete}>Delete</ContextMenu.Item>
          </ContextMenu.Menu>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      <PlaylistIconPicker open={iconAnchor !== null} anchor={iconAnchor} icon={playlist.icon} onOpenChange={(open) => { if (!open) setIconAnchor(null); }} onSelect={onSetIcon} />
    </div>
  );
}

/** The project's playlists: pick one to list its scenes, drag to reorder. New playlists open for naming. */
export function PlaylistsPanel({ newPlaylistId }: { newPlaylistId?: string | null }) {
  const { features } = useWorkbenchContext();
  const { playlists } = features;
  const confirm = useConfirm();
  const [editingId, setEditingId] = useState<string | null>(null);
  useEffect(() => { if (newPlaylistId) setEditingId(newPlaylistId); }, [newPlaylistId]);
  const canDelete = playlists.playlists.length > 1;
  const statusesOf = useSceneStatuses();
  const monitorsOf = (playlist: PlaylistEntry) => [...new Set(playlist.sceneIds.flatMap(statusesOf))].sort().reverse();
  const { items, dnd } = useSortableOrder({
    items: playlists.playlists,
    getId: playlistId,
    commit: ({ id, toIndex }: SortableOrderCommit) => playlists.reorderPlaylist(id, toIndex),
  });

  async function requestDelete(playlist: PlaylistEntry) {
    const confirmed = await confirm({
      title: `Delete "${playlist.name}"?`,
      description: 'Its scenes stay in the project.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (confirmed) playlists.deletePlaylist(playlist.id);
  }

  return (
    <Panel divider="end">
      <Panel.Header>
        <Panel.HeaderContent>Playlists</Panel.HeaderContent>
        <Panel.HeaderActions>
          <Button.Icon label="New playlist" onClick={() => setEditingId(playlists.addPlaylist())}><Plus /></Button.Icon>
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body>
        <ScrollArea className="size-full" viewportClassName="p-2 scroll-p-2" aria-label="Playlists" viewportRole="list"
          viewportProps={{ 'data-shortcut-panel': 'stream-playlists', 'data-shortcut-selection': playlists.activePlaylistId, tabIndex: -1 }}
          onViewportKeyDown={moveStreamRowFocus}>
          <SortableList.Root {...dnd}>
            {items.map((playlist, index) => (
              <PlaylistRowItem
                key={playlist.id}
                playlist={playlist}
                selected={playlist.id === playlists.activePlaylistId}
                monitors={monitorsOf(playlist)}
                editing={playlist.id === editingId}
                canDelete={canDelete}
                onChoose={() => playlists.choosePlaylist(playlist.id)}
                onMove={(offset) => playlists.reorderPlaylist(playlist.id, index + offset)}
                onRename={(name) => playlists.renamePlaylist(playlist.id, name)}
                onSetIcon={(icon) => playlists.setPlaylistIcon(playlist.id, icon)}
                onEditingDone={() => setEditingId(null)}
                onDuplicate={() => playlists.duplicatePlaylist(playlist.id)}
                onDelete={() => { void requestDelete(playlist); }}
              />
            ))}
          </SortableList.Root>
        </ScrollArea>
      </Panel.Body>
    </Panel>
  );
}
