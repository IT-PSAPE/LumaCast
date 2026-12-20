import { useMemo, useRef, useState, type HTMLAttributes, type MouseEvent as ReactMouseEvent } from 'react';
import type { Id } from '@lumacast/kernel';
import type { SlideBackground, SlideElement } from '@lumacast/composition';
import type { useMultiSelection } from '@lumacast/selection';
import { ContextMenu, useConfirm, useContextMenuTrigger } from '@lumacast/ui';
import { LazySceneStage } from '@renderer/components/display/lazy-scene-stage';
import { SceneFrame } from '@renderer/components/display/scene-frame';
import { RenameField, type RenameFieldHandle } from '@renderer/components/form/rename-field';
import { Thumbnail } from '@renderer/components/display/thumbnail';
import { useSortableItem } from '@renderer/components/layout/sortable-list';
import { useScrollAreaActiveItem } from '@renderer/components/layout/use-scroll-active-item';
import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import { useMediaProxyMap } from '../../hooks/use-media-proxy-map';
import { buildRenderScene } from '../../rendering/build-render-scene';
import { consumeCollectionShortcut, getCollectionShortcut } from '@renderer/utils/collection-shortcuts';
import { useFocusedMenuActions } from '@renderer/utils/focused-menu-actions';
import { menuCommandClaimRegistry } from '@lumacast/commands';
import { isEditorListDragging } from './editor-list-navigation';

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
  onRename: (id: Id, name: string) => void;
}

function ResourceListItemBody({ id, name, preview, noun, isActive, selection, onSelect, onContextMenu, onDuplicate, onDelete, onRename }: ResourceListItemProps) {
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
  const { onKeyDown: triggerKeyDown, ...otherTriggerHandlers } = triggerHandlers;
  const { onKeyDown: dragKeyDown, ...otherHandleProps } = handleProps as HTMLAttributes<HTMLDivElement>;
  const renameRef = useRef<RenameFieldHandle>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const [rowFocused, setRowFocused] = useState(false);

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

  function duplicateSelection() {
    for (const selectedId of selection.actionIds(id)) onDuplicate(selectedId);
  }

  useFocusedMenuActions(rowRef, {
    'edit.selectAll': rowFocused ? selection.selectAll : undefined,
    'edit.clearSelection': rowFocused && selection.selectedIds.size ? selection.clearSelection : undefined,
    'edit.duplicate': rowFocused ? duplicateSelection : undefined,
    'edit.delete': rowFocused ? handleDelete : undefined,
  });

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    triggerKeyDown?.(event);
    if (event.defaultPrevented || event.target !== event.currentTarget) return;
    const shortcut = getCollectionShortcut(event);
    if (shortcut === 'toggle' || shortcut === 'rename' || shortcut === 'duplicate' || shortcut === 'delete') {
      consumeCollectionShortcut(event, shortcut);
      if (shortcut === 'delete') menuCommandClaimRegistry.claim('edit.delete');
      if (event.repeat || isEditorListDragging()) return;
      if (shortcut === 'toggle') selection.select(id, { ctrlKey: true });
      if (shortcut === 'rename' && selection.actionIds(id).length === 1) renameRef.current?.startEditing();
      if (shortcut === 'duplicate') duplicateSelection();
      if (shortcut === 'delete') void handleDelete();
      return;
    }
    dragKeyDown?.(event);
  }

  const selectedCount = selection.actionIds(id).length;
  const isSelected = selection.selectedIds.has(id);

  return (
    <>
      <Thumbnail.Tile
        data-shortcut-id={id}
        {...otherTriggerHandlers}
        {...otherHandleProps}
        onKeyDown={handleKeyDown}
        onFocusCapture={(event) => setRowFocused(event.target === event.currentTarget)}
        onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setRowFocused(false); }}
        ref={(node) => {
          rowRef.current = node;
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
          <RenameField ref={renameRef} value={name} label={`Rename ${noun} ${name}`}
            className="text-body-sm text-tertiary" onValueChange={(next) => onRename(id, next)} />
        </Thumbnail.Caption>
      </Thumbnail.Tile>
      <ContextMenu.Portal>
        <ContextMenu.Menu>
          {selectedCount === 1 ? <ContextMenu.Item onSelect={() => renameRef.current?.startEditing()}>Rename</ContextMenu.Item> : null}
          <ContextMenu.Item onSelect={duplicateSelection}>{selectedCount > 1 ? `Duplicate ${selectedCount} ${noun}s` : 'Duplicate'}</ContextMenu.Item>
          <ContextMenu.Separator />
          <ContextMenu.Item variant="destructive" onSelect={() => { void handleDelete(); }}>{selectedCount > 1 ? `Delete ${selectedCount} ${noun}s` : 'Delete'}</ContextMenu.Item>
        </ContextMenu.Menu>
      </ContextMenu.Portal>
    </>
  );
}

/** One thumbnail row of the overlay, stage and theme editor lists, with its Rename/Duplicate/Delete menu. */
export const ResourceListItem = withContextMenu(ResourceListItemBody, 'ResourceListItem');
