import { useMemo, useState } from 'react';
import { InlineRenameInput, collectLibrarySources, findPlacementInScene, groupLibrarySources, sourceIcon, useWorkbenchContext, type LibrarySource } from '@lumacast/stream-studio';
import type { MenuEntry } from '@lumacast/ui';
import { EmptyState, Label, ListRow, Body, PointContextMenu, useConfirm, usePointContextMenu } from '@lumacast/ui';
import { useBinControls } from '@renderer/components/controls/bin-controls';
import { Thumbnail } from '@renderer/components/display/thumbnail';
import { ThumbnailGrid } from '@renderer/components/layout/thumbnail-grid';
import { useStreamRowShortcuts } from './stream-shortcuts';
import { StreamSourceThumbnail } from './stream-thumbnails';

function SourceBinItem({ entry, mode }: { entry: LibrarySource; mode: 'grid' | 'list' }) {
  const { features, runtime, working } = useWorkbenchContext();
  const { sources } = features;
  const menu = usePointContextMenu();
  const placement = findPlacementInScene(runtime.activeScene, entry);
  const selected = placement !== null && sources.selectedSourceId === placement.id;
  const { source } = entry;
  const audioOnly = source.kind === 'microphone' || source.kind === 'desktop-audio' || source.kind === 'application-audio' || (source.kind === 'media' && source.mediaKind === 'audio');
  const select = () => { if (placement) sources.selectSource(placement.id); };
  // Without Studio Mode the open scene is on air; the scene editor adds sources there.
  const canAdd = runtime.project.studioMode;
  const add = () => { if (canAdd) sources.reuseSource(source.id); };
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState(false);
  const busy = working || !!features.scenes.transition;
  const rename = () => { if (!busy) setRenaming(true); };
  const requestDelete = async () => {
    const count = entry.sourceIdsByScene.size;
    const scope = count === 1 ? `“${entry.sceneName}”` : `all ${count} scenes that use it`;
    const confirmed = await confirm({
      title: `Delete "${source.name}"?`,
      description: `This removes every copy of this source from ${scope}.${runtime.project.studioMode ? '' : ' This can change live output.'}`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (confirmed) sources.deleteLibrarySource(entry);
  };
  const shortcuts = useStreamRowShortcuts('source', source.id, rename, { remove: requestDelete });
  const title = (
    <Body.sm
      className={renaming ? 'w-full truncate' : 'w-fit max-w-full truncate'}
      onDoubleClick={(event) => { event.preventDefault(); event.stopPropagation(); rename(); }}
    >
      {renaming ? (
        <InlineRenameInput value={source.name} label={`Rename source ${source.name}`}
          onCommit={(name) => {
            setRenaming(false);
            if (name && name !== source.name) sources.renameLibrarySource(entry, name);
          }}
          onCancel={() => setRenaming(false)} />
      ) : source.name}
    </Body.sm>
  );
  const entries: MenuEntry[] = [
    { id: 'source-bin.select', label: 'Select', disabled: !placement, onSelect: select },
    { id: 'source-bin.add', label: 'Add to scene', disabled: !canAdd, onSelect: add },
    { separator: true },
    { id: 'source-bin.rename', label: 'Rename', disabled: busy, onSelect: rename },
    { id: 'source-bin.delete', label: 'Delete', disabled: busy, danger: true, onSelect: requestDelete },
  ];

  return (
    <>
      {mode === 'grid'
        ? (
          <Thumbnail.Tile {...shortcuts} selected={selected} onClick={select} onDoubleClick={add} onContextMenu={(event) => menu.show(event)} aria-label={source.name}>
            <Thumbnail.Body>
              {audioOnly
                ? <span className="grid size-full place-items-center text-tertiary [&_svg]:size-icon-lg">{sourceIcon(source.kind, source.mediaKind)}</span>
                : <StreamSourceThumbnail sceneId={entry.sceneId} sourceId={source.id} />}
            </Thumbnail.Body>
            <Thumbnail.Caption>
              <div className="flex min-w-0 items-center gap-1.5 text-secondary">
                <span className="shrink-0 text-tertiary">{sourceIcon(source.kind, source.mediaKind)}</span>
                {title}
              </div>
            </Thumbnail.Caption>
          </Thumbnail.Tile>
        )
        : (
          <div onContextMenu={(event) => menu.show(event)}>
            <ListRow density="compact" selected={selected} onClick={select} surfaceProps={{ ...shortcuts, 'aria-label': source.name, onDoubleClick: add }}>
              <ListRow.Leading>{sourceIcon(source.kind, source.mediaKind)}</ListRow.Leading>
              <ListRow.Content>{title}</ListRow.Content>
            </ListRow>
          </div>
        )}
      <PointContextMenu open={menu.open} position={menu.position} entries={entries} label={`${source.name} options`} onClose={menu.close} />
    </>
  );
}

/** Every source used by any scene, grouped by kind. Click selects it when the previewed scene has it; double-click the thumbnail to add or the title to rename. */
export function SourceBin({ columns }: { columns: number }) {
  const { runtime } = useWorkbenchContext();
  const { state } = useBinControls();
  const entries = useMemo(() => collectLibrarySources(runtime.project.scenes), [runtime.project.scenes]);
  const groups = useMemo(() => groupLibrarySources(entries, state.searchValue), [entries, state.searchValue]);

  if (entries.length === 0) return <EmptyState.Root fill><EmptyState.Title>No sources</EmptyState.Title></EmptyState.Root>;
  if (groups.length === 0) return <EmptyState.Root fill><EmptyState.Title>No results</EmptyState.Title></EmptyState.Root>;
  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => (
        <section key={group.id} aria-label={group.label} className="flex flex-col gap-1.5">
          <Label.md tone="secondary">{group.label}</Label.md>
          {state.viewMode === 'grid'
            ? <ThumbnailGrid columns={columns}>{group.entries.map((entry) => <SourceBinItem key={entry.source.id} entry={entry} mode="grid" />)}</ThumbnailGrid>
            : <div className="flex flex-col gap-0.5">{group.entries.map((entry) => <SourceBinItem key={entry.source.id} entry={entry} mode="list" />)}</div>}
        </section>
      ))}
    </div>
  );
}
