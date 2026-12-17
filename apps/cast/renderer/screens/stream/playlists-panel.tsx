import { List, Plus } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useWorkbenchContext } from '@lumacast/stream-studio';
import { Button, ContextMenu, ListRow, Panel, ScrollArea, useConfirm, useContextMenuTrigger, type ListRowSurfaceProps } from '@lumacast/ui';
import { RenameField, type RenameFieldHandle } from '@renderer/components/form/rename-field';
import { SortableList, useSortableItem, useSortableOrder, type SortableOrderCommit } from '@renderer/components/layout/sortable-list';

interface PlaylistEntry { id: string; name: string }

const playlistId = (playlist: PlaylistEntry) => playlist.id;

/** Inside the ContextMenu.Root, which the trigger hook needs to find. */
function PlaylistRowSurface({ playlist, selected, renameRef, dragProps, onChoose, onRename, onEditingDone }: {
  playlist: PlaylistEntry;
  selected: boolean;
  renameRef: React.RefObject<RenameFieldHandle | null>;
  dragProps: ReturnType<typeof useSortableItem>['handleProps'];
  onChoose: () => void;
  onRename: (name: string) => void;
  onEditingDone: () => void;
}) {
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger();
  return (
    <ListRow density="compact" selected={selected} onClick={onChoose} surfaceRef={triggerRef} surfaceProps={{
      ...(dragProps as ListRowSurfaceProps),
      ...triggerHandlers,
      onKeyDown: (event) => {
        // Space lifts the row; Enter stays the row's select, and typing a name never drags it.
        if (event.key !== 'Enter' && event.target === event.currentTarget) (dragProps.onKeyDown as ListRowSurfaceProps['onKeyDown'])?.(event);
        triggerHandlers.onKeyDown(event);
      },
    }}>
      <ListRow.Leading><List className="size-icon-sm" /></ListRow.Leading>
      <ListRow.Content>
        <RenameField
          ref={renameRef}
          value={playlist.name}
          label={`Rename playlist ${playlist.name}`}
          className="label-xs"
          onValueChange={(name) => { onRename(name); onEditingDone(); }}
        />
      </ListRow.Content>
    </ListRow>
  );
}

function PlaylistRowItem({ playlist, selected, editing, canDelete, onChoose, onMove, onRename, onEditingDone, onDuplicate, onDelete }: {
  playlist: PlaylistEntry;
  selected: boolean;
  editing: boolean;
  canDelete: boolean;
  onChoose: () => void;
  onMove: (offset: -1 | 1) => void;
  onRename: (name: string) => void;
  onEditingDone: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const renameRef = useRef<RenameFieldHandle>(null);
  const { containerRef, containerStyle, handleProps } = useSortableItem(playlist.id);

  useEffect(() => {
    if (editing) renameRef.current?.startEditing();
  }, [editing]);

  return (
    <div ref={containerRef} style={containerStyle}>
      <ContextMenu.Root>
        <PlaylistRowSurface playlist={playlist} selected={selected} renameRef={renameRef} dragProps={handleProps} onChoose={onChoose} onRename={onRename} onEditingDone={onEditingDone} />
        <ContextMenu.Portal>
          <ContextMenu.Menu>
            <ContextMenu.Item onSelect={() => onMove(-1)}>Move up</ContextMenu.Item>
            <ContextMenu.Item onSelect={() => onMove(1)}>Move down</ContextMenu.Item>
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={() => renameRef.current?.startEditing()}>Rename</ContextMenu.Item>
            <ContextMenu.Item onSelect={onDuplicate}>Duplicate</ContextMenu.Item>
            <ContextMenu.Separator />
            <ContextMenu.Item variant="destructive" disabled={!canDelete} onSelect={onDelete}>Delete</ContextMenu.Item>
          </ContextMenu.Menu>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </div>
  );
}

/** The project's playlists: pick one to list its scenes, drag to reorder. New playlists open for naming. */
export function PlaylistsPanel() {
  const { features } = useWorkbenchContext();
  const { playlists } = features;
  const confirm = useConfirm();
  const [editingId, setEditingId] = useState<string | null>(null);
  const canDelete = playlists.playlists.length > 1;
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
        <ScrollArea className="size-full" viewportClassName="p-2 scroll-p-2" aria-label="Playlists" viewportRole="list">
          <SortableList.Root {...dnd}>
            {items.map((playlist, index) => (
              <PlaylistRowItem
                key={playlist.id}
                playlist={playlist}
                selected={playlist.id === playlists.activePlaylistId}
                editing={playlist.id === editingId}
                canDelete={canDelete}
                onChoose={() => playlists.choosePlaylist(playlist.id)}
                onMove={(offset) => playlists.reorderPlaylist(playlist.id, index + offset)}
                onRename={(name) => playlists.renamePlaylist(playlist.id, name)}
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
