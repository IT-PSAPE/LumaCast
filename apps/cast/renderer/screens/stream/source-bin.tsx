import { useMemo } from 'react';
import { collectLibrarySources, findPlacementInScene, groupLibrarySources, sourceIcon, useWorkbenchContext, type LibrarySource } from '@lumacast/stream-studio';
import type { MenuEntry } from '@lumacast/ui';
import { EmptyState, Label, ListRow, Paragraph, PointContextMenu, usePointContextMenu } from '@lumacast/ui';
import { useBinControls } from '@renderer/components/controls/bin-controls';
import { Thumbnail } from '@renderer/components/display/thumbnail';
import { ThumbnailGrid } from '@renderer/components/layout/thumbnail-grid';
import { StreamSourceThumbnail } from './stream-thumbnails';

function SourceBinItem({ entry, mode }: { entry: LibrarySource; mode: 'grid' | 'list' }) {
  const { features, runtime } = useWorkbenchContext();
  const { sources } = features;
  const menu = usePointContextMenu();
  const placement = findPlacementInScene(runtime.activeScene, entry);
  const selected = placement !== null && sources.selectedSourceId === placement.id;
  const { source } = entry;
  const audioOnly = source.kind === 'microphone' || source.kind === 'desktop-audio' || source.kind === 'application-audio' || (source.kind === 'media' && source.mediaKind === 'audio');
  const select = () => { if (placement) sources.selectSource(placement.id); };
  const add = () => sources.reuseSource(source.id);
  const entries: MenuEntry[] = [
    { id: 'source-bin.select', label: 'Select', disabled: !placement, onSelect: select },
    { id: 'source-bin.add', label: 'Add to scene', onSelect: add },
  ];

  return (
    <>
      {mode === 'grid'
        ? (
          <Thumbnail.Tile selected={selected} onClick={select} onDoubleClick={add} onContextMenu={(event) => menu.show(event)} aria-label={source.name}>
            <Thumbnail.Body>
              {audioOnly
                ? <span className="grid size-full place-items-center text-tertiary [&_svg]:size-icon-lg">{sourceIcon(source.kind, source.mediaKind)}</span>
                : <StreamSourceThumbnail sceneId={entry.sceneId} sourceId={source.id} />}
            </Thumbnail.Body>
            <Thumbnail.Caption>
              <div className="flex min-w-0 items-center gap-1.5 text-secondary">
                <span className="shrink-0 text-tertiary">{sourceIcon(source.kind, source.mediaKind)}</span>
                <Paragraph.xs className="truncate">{source.name}</Paragraph.xs>
              </div>
            </Thumbnail.Caption>
          </Thumbnail.Tile>
        )
        : (
          <div onContextMenu={(event) => menu.show(event)}>
            <ListRow density="compact" selected={selected} onClick={select} surfaceProps={{ onDoubleClick: add }}>
              <ListRow.Leading>{sourceIcon(source.kind, source.mediaKind)}</ListRow.Leading>
              <ListRow.Content><Paragraph.xs className="truncate">{source.name}</Paragraph.xs></ListRow.Content>
            </ListRow>
          </div>
        )}
      <PointContextMenu open={menu.open} position={menu.position} entries={entries} label={`${source.name} options`} onClose={menu.close} />
    </>
  );
}

/** Every source used by any scene, grouped by kind. Click selects it when the previewed scene has it; double-click or the menu adds it. */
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
          <Label.sm tone="secondary">{group.label}</Label.sm>
          {state.viewMode === 'grid'
            ? <ThumbnailGrid columns={columns}>{group.entries.map((entry) => <SourceBinItem key={entry.key} entry={entry} mode="grid" />)}</ThumbnailGrid>
            : <div className="flex flex-col gap-0.5">{group.entries.map((entry) => <SourceBinItem key={entry.key} entry={entry} mode="list" />)}</div>}
        </section>
      ))}
    </div>
  );
}
