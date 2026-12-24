import { useState, type DragEvent } from 'react';
import { InlineRenameInput, SceneStatusBadges, SceneTile, useWorkbenchContext, type SceneTileProps } from '@lumacast/stream-studio';
import { Button, EmptyState, Label, ListRow, Panel, ScrollArea, useConfirm, Plus } from '@lumacast/ui';
import type { StreamScene } from '@lumacast/stream-model';
import { SortableList, useSortableItem, useSortableOrder, type SortableOrderCommit } from '@renderer/components/layout/sortable-list';
import { hasSceneDragData, readSceneDragData } from './scene-drag';
import { playlistSceneMenu } from './scene-menu';
import { useSceneEditing } from './use-scene-editing';
import { useSceneStatuses } from './scene-status';
import { StreamSceneThumbnail } from './stream-thumbnails';
import { moveStreamRowFocus, useStreamRowShortcuts } from './stream-shortcuts';

const sceneId = (scene: StreamScene) => scene.id;

function PlaylistScene({ scene }: { scene: StreamScene }) {
  const { features, runtime } = useWorkbenchContext();
  const { scenes, program, playlists } = features;
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState(false);
  const { containerRef, containerStyle, handleProps } = useSortableItem(scene.id);
  const statusesOf = useSceneStatuses();
  const { editScene } = useSceneEditing();

  async function requestDelete() {
    const confirmed = await confirm({
      title: `Delete "${scene.name}"?`,
      description: 'The scene and its sources are removed from the project and from every playlist.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (confirmed) scenes.deleteScenes([scene.id]);
  }

  const rename = () => setRenaming(true);
  const duplicate = () => void scenes.duplicateActiveScene(scene.id);
  const menuEntries = playlistSceneMenu({
    otherPlaylists: playlists.playlists.filter((playlist) => playlist.id !== playlists.activePlaylistId && !playlist.sceneIds.includes(scene.id)),
    canTransition: program.canTransition(scene.id),
    canDelete: runtime.project.scenes.length > 1,
    onEdit: runtime.project.studioMode ? undefined : () => editScene(scene.id),
    onTransition: () => scenes.transitionScene(scene.id),
    onRename: rename,
    onDuplicate: duplicate,
    onAddToPlaylist: (playlistId) => playlists.addSceneToPlaylist(scene.id, playlistId),
    onRemoveFromPlaylist: () => playlists.removeSceneFromPlaylist(scene.id),
    onDelete: () => { void requestDelete(); },
  });

  const dragProps = handleProps as NonNullable<SceneTileProps['surfaceProps']>;
  const shortcuts = useStreamRowShortcuts('scene', scene.id, rename, { duplicate, lift: dragProps.onKeyDown });
  return (
    <div ref={containerRef} style={containerStyle}>
      <SceneTile
        name={scene.name}
        thumbnail={<StreamSceneThumbnail sceneId={scene.id} />}
        statuses={statusesOf(scene.id)}
        selected={scene.id === runtime.project.activeSceneId}
        menuEntries={menuEntries}
        surfaceProps={renaming ? undefined : { ...dragProps, ...shortcuts }}
        onSelect={() => scenes.chooseScene(scene.id)}
        onActivate={() => scenes.transitionScene(scene.id)}
        onRename={rename}
        nameSlot={renaming
          ? <InlineRenameInput
            wrap
            value={scene.name}
            label={`Rename scene ${scene.name}`}
            onCommit={(name) => { setRenaming(false); if (name && name !== scene.name) scenes.renameScene(scene.id, name); }}
            onCancel={() => setRenaming(false)}
          />
          : undefined}
      />
    </div>
  );
}

/**
 * Scenes on a monitor that the open playlist does not list, so Program never shows a scene nothing here accounts for.
 * A row opens the playlist that holds its scene.
 */
function ScenesElsewhere() {
  const { features: { playlists }, runtime: { project } } = useWorkbenchContext();
  const statusesOf = useSceneStatuses();
  const elsewhere = project.scenes.filter((scene) => statusesOf(scene.id).length > 0 && !playlists.activePlaylist.sceneIds.includes(scene.id));
  if (elsewhere.length === 0) return null;
  return (
    <div role="group" aria-label="On air from outside this playlist" className="shrink-0 border-t border-secondary p-1">
      {elsewhere.map((scene) => {
        const holder = playlists.playlists.find((playlist) => playlist.sceneIds.includes(scene.id));
        return (
          <ListRow key={scene.id} density="compact" title={holder ? `Open ${holder.name}` : undefined} onClick={holder && (() => playlists.choosePlaylist(holder.id))}>
            <ListRow.Leading><SceneStatusBadges statuses={statusesOf(scene.id)} /></ListRow.Leading>
            <ListRow.Content><Label.sm tone="primary">{scene.name}</Label.sm></ListRow.Content>
            <ListRow.Trailing><Label.sm tone="muted">{holder?.name ?? 'No playlist'}</Label.sm></ListRow.Trailing>
          </ListRow>
        );
      })}
    </div>
  );
}

/** The active playlist's scenes in air order. Click a preview to select, double-click it to transition or double-click a title to rename. */
export function ScenesPanel() {
  const { features, runtime } = useWorkbenchContext();
  const { playlists } = features;
  const { createScene } = useSceneEditing();
  const { items, dnd } = useSortableOrder({
    items: playlists.activeScenes,
    getId: sceneId,
    commit: (change: SortableOrderCommit) => {
      for (const id of change.movedIds) playlists.reorderPlaylistScene(id, change.toIndex);
    },
  });

  // A scene dragged from the Scene library joins this playlist.
  const [dropActive, setDropActive] = useState(false);
  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (!hasSceneDragData(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropActive(true);
  }
  function handleDrop(event: DragEvent<HTMLElement>) {
    setDropActive(false);
    const droppedId = readSceneDragData(event.dataTransfer);
    if (!droppedId) return;
    event.preventDefault();
    if (!playlists.activePlaylist.sceneIds.includes(droppedId)) playlists.addSceneToPlaylist(droppedId);
  }

  return (
    <Panel divider="end">
      <Panel.Header>
        <Panel.HeaderContent>Scenes</Panel.HeaderContent>
        <Panel.HeaderActions>
          <Button.Icon label="New scene" onClick={createScene}><Plus /></Button.Icon>
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body
        className={dropActive ? 'ring-2 ring-inset ring-brand' : undefined}
        onDragOver={handleDragOver}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false); }}
        onDrop={handleDrop}
      >
        <ScrollArea className="size-full" viewportClassName="p-2 scroll-p-2" aria-label="Scenes" viewportRole="list"
          viewportProps={{ 'data-shortcut-panel': 'stream-scenes', 'data-shortcut-selection': runtime.project.activeSceneId, tabIndex: -1 }}
          onViewportKeyDown={moveStreamRowFocus}>
          {items.length === 0
            ? <EmptyState.Root fill><EmptyState.Title>No scenes in this playlist</EmptyState.Title></EmptyState.Root>
            : (
              <SortableList.Root {...dnd}>
                <div className="flex flex-col gap-1">
                  {items.map((scene) => <PlaylistScene key={scene.id} scene={scene} />)}
                </div>
              </SortableList.Root>
            )}
        </ScrollArea>
      </Panel.Body>
      <ScenesElsewhere />
    </Panel>
  );
}
