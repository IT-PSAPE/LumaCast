import { useMemo, type MouseEvent as ReactMouseEvent } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideBackground, SlideElement } from '@lumacast/composition';
import type { useMultiSelection } from '@lumacast/selection';
import { ContextMenu, useConfirm, useContextMenuTrigger } from '@lumacast/ui';
import { LazySceneStage } from '@renderer/components/display/lazy-scene-stage';
import { SceneFrame } from '@renderer/components/display/scene-frame';
import { Thumbnail } from '@renderer/components/display/thumbnail';
import { useSortableItem } from '@renderer/components/layout/sortable-list';
import { useScrollAreaActiveItem } from '@renderer/components/layout/use-scroll-active-item';
import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import { useMediaProxyMap } from '../../hooks/use-media-proxy-map';
import { buildRenderScene } from '../../rendering/build-render-scene';

interface ResourceListItemProps {
  id: Id;
  name: string;
  /** What the thumbnail shows. Pass a stable `elements` array: the scene is rebuilt when it changes, not when the name does. */
  preview: { width: number; height: number; background: SlideBackground | null; elements: SlideElement[] };
  /** Singular noun for the dialog and menu text: "overlay" gives "Delete 2 overlays". */
  noun: string;
  isActive: boolean;
  selection: ReturnType<typeof useMultiSelection>;
  onSelect: (event: ReactMouseEvent<HTMLElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onDuplicate: (id: Id) => void;
  onDelete: (id: Id) => void | Promise<void>;
  onRename: (id: Id) => void;
  /** A double click on the caption starts the rename. */
  renameOnDoubleClick?: boolean;
}

function ResourceListItemBody({ id, name, preview, noun, isActive, selection, onSelect, onContextMenu, onDuplicate, onDelete, onRename, renameOnDoubleClick = false }: ResourceListItemProps) {
  const confirm = useConfirm();
  const mediaProxyBySource = useMediaProxyMap();
  const { width, height, background, elements } = preview;
  const scene = useMemo(
    () => buildRenderScene({ width, height, background }, elements, { proxyMediaBySource: mediaProxyBySource }),
    [mediaProxyBySource, width, height, background, elements],
  );
  const activeRef = useScrollAreaActiveItem<HTMLDivElement>(isActive);
  const { ref: triggerRef, onContextMenu: triggerContextMenu, ...triggerHandlers } = useContextMenuTrigger();
  const { containerRef, containerStyle, handleProps } = useSortableItem(id);

  function handleContextMenuTrigger(event: ReactMouseEvent<HTMLElement>) {
    onContextMenu(event);
    triggerContextMenu(event);
  }

  async function handleDelete() {
    const selectedIds = selection.actionIds(id);
    const isBulk = selectedIds.length > 1;
    const ok = await confirm({
      title: isBulk ? `Delete ${selectedIds.length} ${noun}s?` : `Delete "${name}"?`,
      description: isBulk ? `These ${noun}s will be permanently removed.` : `This ${noun} will be permanently removed.`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (ok) {
      for (const selectedId of selectedIds) await onDelete(selectedId);
    }
  }

  const selectedCount = selection.actionIds(id).length;
  const isSelected = selection.selectedIds.has(id);
  const label = <span className="min-w-0 truncate text-body-sm text-tertiary">{name}</span>;

  return (
    <>
      <Thumbnail.Tile
        {...triggerHandlers}
        {...handleProps}
        ref={(node) => {
          activeRef.current = node;
          triggerRef(node);
          containerRef(node);
        }}
        style={containerStyle}
        className="cursor-grab active:cursor-grabbing"
        onContextMenu={handleContextMenuTrigger}
        onClick={onSelect}
        aria-selected={isSelected}
        selected={isActive || isSelected}
      >
        <Thumbnail.Body>
          <SceneFrame width={scene.width} height={scene.height} className="bg-tertiary" stageClassName="absolute inset-0" checkerboard>
            <LazySceneStage scene={scene} surface="list" className="absolute inset-0" />
          </SceneFrame>
        </Thumbnail.Body>
        <Thumbnail.Caption>
          {renameOnDoubleClick ? <div onDoubleClick={(event) => { event.stopPropagation(); onRename(id); }}>{label}</div> : label}
        </Thumbnail.Caption>
      </Thumbnail.Tile>
      <ContextMenu.Portal>
        <ContextMenu.Menu>
          {selectedCount === 1 ? <ContextMenu.Item onSelect={() => onRename(id)}>Rename</ContextMenu.Item> : null}
          <ContextMenu.Item onSelect={() => { for (const selectedId of selection.actionIds(id)) onDuplicate(selectedId); }}>{selectedCount > 1 ? `Duplicate ${selectedCount} ${noun}s` : 'Duplicate'}</ContextMenu.Item>
          <ContextMenu.Separator />
          <ContextMenu.Item variant="destructive" onSelect={() => { void handleDelete(); }}>{selectedCount > 1 ? `Delete ${selectedCount} ${noun}s` : 'Delete'}</ContextMenu.Item>
        </ContextMenu.Menu>
      </ContextMenu.Portal>
    </>
  );
}

/** One thumbnail row of the overlay, stage and theme editor lists, with its Rename/Duplicate/Delete menu. */
export const ResourceListItem = withContextMenu(ResourceListItemBody, 'ResourceListItem');
