import { Browsers } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { InlineRenameInput, SceneStatusBadges, sceneTileLabel, useWorkbenchContext } from '@lumacast/stream-studio';
import type { MenuEntry } from '@lumacast/ui';
import { EmptyState, ListRow, Body, PointContextMenu, usePointContextMenu } from '@lumacast/ui';
import type { StreamScene } from '@lumacast/stream-model';
import { useBinControls } from '@renderer/components/controls/bin-controls';
import { Thumbnail } from '@renderer/components/display/thumbnail';
import { ThumbnailGrid } from '@renderer/components/layout/thumbnail-grid';
import { writeSceneDragData } from './scene-drag';
import { useSceneEditing } from './use-scene-editing';
import { useSceneStatuses } from './scene-status';
import { StreamSceneThumbnail } from './stream-thumbnails';
import { useStreamRowShortcuts } from './stream-shortcuts';

function SceneBinItem({ scene, mode }: { scene: StreamScene; mode: 'grid' | 'list' }) {
  const { features, runtime } = useWorkbenchContext();
  const { scenes, program, playlists } = features;
  const menu = usePointContextMenu();
  const inPlaylist = playlists.activePlaylist.sceneIds.includes(scene.id);
  const selected = scene.id === runtime.project.activeSceneId;
  const statuses = useSceneStatuses()(scene.id);
  const { editScene } = useSceneEditing();
  const [renaming, setRenaming] = useState(false);
  const rename = () => setRenaming(true);
  const duplicate = () => void scenes.duplicateActiveScene(scene.id);
  const shortcuts = useStreamRowShortcuts('scene', scene.id, rename, { duplicate });
  const title = (
    <Body.sm
      className={renaming ? 'w-full truncate' : 'w-fit max-w-full truncate'}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation(); rename(); }}
    >
      {renaming ? (
        <InlineRenameInput value={scene.name} label={`Rename scene ${scene.name}`}
          onCommit={(name) => {
            setRenaming(false);
            if (name && name !== scene.name) scenes.renameScene(scene.id, name);
          }}
          onCancel={() => setRenaming(false)} />
      ) : scene.name}
    </Body.sm>
  );
  const entries: MenuEntry[] = [
    ...(runtime.project.studioMode ? [] : [{ id: 'scene-bin.edit', label: 'Edit', onSelect: () => editScene(scene.id) }]),
    { id: 'scene-bin.preview', label: 'Preview', onSelect: () => scenes.chooseScene(scene.id) },
    { id: 'scene-bin.transition', label: 'Transition', disabled: !program.canTransition(scene.id), onSelect: () => scenes.transitionScene(scene.id) },
    { separator: true },
    { id: 'scene-bin.add', label: `Add to ${playlists.activePlaylist.name}`, disabled: inPlaylist, onSelect: () => playlists.addSceneToPlaylist(scene.id) },
    { separator: true },
    { id: 'scene-bin.rename', label: 'Rename', onSelect: rename },
    { id: 'scene-bin.duplicate', label: 'Duplicate', onSelect: duplicate },
  ];
  const dragProps = { draggable: !renaming, onDragStart: (event: React.DragEvent<HTMLElement>) => writeSceneDragData(event.dataTransfer, scene.id) };

  return (
    <>
      {mode === 'grid'
        ? (
          <Thumbnail.Tile selected={selected} onClick={() => scenes.chooseScene(scene.id)} onContextMenu={(event) => menu.show(event)} aria-label={sceneTileLabel(scene.name, statuses)} {...dragProps} {...shortcuts}>
            <Thumbnail.Body><StreamSceneThumbnail sceneId={scene.id} /></Thumbnail.Body>
            <Thumbnail.Overlay position="top-left" className="right-0.5"><SceneStatusBadges statuses={statuses} /></Thumbnail.Overlay>
            <Thumbnail.Caption>
              <div className="flex min-w-0 items-center gap-1.5 text-secondary">
                <Browsers className="size-icon-md shrink-0 text-tertiary" />
                {title}
              </div>
            </Thumbnail.Caption>
          </Thumbnail.Tile>
        )
        : (
          <div {...dragProps} onContextMenu={(event) => menu.show(event)}>
            <ListRow density="compact" selected={selected} onClick={() => scenes.chooseScene(scene.id)} surfaceProps={shortcuts}>
              <ListRow.Leading><Browsers className="size-icon-md" /></ListRow.Leading>
              <ListRow.Content>{title}</ListRow.Content>
              {statuses.length > 0 && <ListRow.Trailing><SceneStatusBadges statuses={statuses} /></ListRow.Trailing>}
            </ListRow>
          </div>
        )}
      <PointContextMenu open={menu.open} position={menu.position} entries={entries} label={`${scene.name} options`} onClose={menu.close} />
    </>
  );
}

/** Every scene of the project, in a playlist or not. Click previews; the menu or a drag adds it to the active playlist. */
export function SceneBin({ columns }: { columns: number }) {
  const { runtime } = useWorkbenchContext();
  const { state } = useBinControls();
  const query = state.searchValue.trim().toLowerCase();
  const scenes = useMemo(() => runtime.project.scenes.filter((scene) => !query || scene.name.toLowerCase().includes(query)), [runtime.project.scenes, query]);

  if (scenes.length === 0) return <EmptyState.Root fill><EmptyState.Title>No results</EmptyState.Title></EmptyState.Root>;
  return state.viewMode === 'grid'
    ? <ThumbnailGrid columns={columns}>{scenes.map((scene) => <SceneBinItem key={scene.id} scene={scene} mode="grid" />)}</ThumbnailGrid>
    : <div className="flex flex-col gap-0.5">{scenes.map((scene) => <SceneBinItem key={scene.id} scene={scene} mode="list" />)}</div>;
}
