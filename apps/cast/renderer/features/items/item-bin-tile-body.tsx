import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import { useEffect, useMemo, useRef } from 'react';
import { itemRefKey } from '../../contexts/use-project-content';
import { ItemIcon } from '../../components/display/entity-icon';
import { Thumbnail } from '../../components/display/thumbnail';
import { RenameField, type RenameFieldHandle } from '../../components/form/rename-field';
import { useContextMenuTrigger } from '@lumacast/ui';
import { useProjectContent } from '../../contexts/use-project-content';
import { useMediaProxyMap } from '../../hooks/use-media-proxy-map';
import { writeItemDragData } from '../../utils/item-drag';
import { buildThumbnailScene } from '../../rendering/build-render-scene';
import type { ItemLike, ItemProps } from './item-bin-types';
import { ItemContextMenuItems } from './item-context-menu-items';
import { ScenePreview } from './scene-preview';
import { useDeleteItem } from './use-delete-item';
import { useDuplicateItem } from './use-duplicate-item';

export function ItemBinTileBody<T extends ItemLike>({ item, itemRef, slides, isSelected, isMultiSelected = false, isEditing, onRenameStarted, isFirst, isLast, onOpen, onRename, onMove, actionItemRefs, onDeleteItems, onMoveItems }: ItemProps<T>) {
  const { slideElementsBySlideId } = useProjectContent();
  const mediaProxyBySource = useMediaProxyMap();
  const firstSlide = slides[0] ?? null;
  const firstSlideElements = firstSlide ? slideElementsBySlideId.get(firstSlide.id) : undefined;
  const scene = useMemo(
    () => (firstSlide ? buildThumbnailScene(firstSlide, firstSlideElements ?? [], { proxyMediaBySource: mediaProxyBySource }) : null),
    [firstSlide, firstSlideElements, mediaProxyBySource],
  );
  const renameRef = useRef<RenameFieldHandle>(null);
  const handleDelete = useDeleteItem(itemRef, item.title);
  const handleDuplicate = useDuplicateItem(itemRef, item.title);
  const targets = actionItemRefs?.length ? actionItemRefs : [itemRef];
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger({
    onDelete: () => {
      if (targets.length > 1) void onDeleteItems?.(targets);
      else void handleDelete();
    },
  });

  useEffect(() => {
    if (isEditing) {
      renameRef.current?.startEditing();
      onRenameStarted?.();
    }
  }, [isEditing, onRenameStarted]);

  function handleOpen(event: React.MouseEvent<HTMLElement>) {
    onOpen(itemRef, event);
  }

  function handleDragStart(event: React.DragEvent<HTMLElement>) {
    writeItemDragData(event.dataTransfer, itemRef);
  }

  function handleRename(title: string) {
    onRename(itemRef, title);
  }

  return (
    <>
      <div
        {...triggerHandlers}
        ref={triggerRef}
        className="group cursor-grab rounded-hairline focus-visible:ring-2 focus-visible:ring-brand"
        draggable
        onDragStart={handleDragStart}
      >
        <Thumbnail.Tile data-deck-item-key={itemRefKey(itemRef)} onClick={handleOpen} selected={isSelected || isMultiSelected}>
          <Thumbnail.Body>
            <ScenePreview scene={scene} />
          </Thumbnail.Body>
          <Thumbnail.Caption>
            <div className="flex items-center gap-2">
              <ItemIcon entity={itemRef} className="size-icon-md shrink-0 text-tertiary" />
              <RenameField
                ref={renameRef}
                value={item.title}
                onValueChange={handleRename} className="text-label-sm"
              />
            </div>
          </Thumbnail.Caption>
        </Thumbnail.Tile>
      </div>
      <ItemContextMenuItems
        itemRef={itemRef}
        renameRef={renameRef}
        isFirst={isFirst}
        isLast={isLast}
        onMove={onMove}
        onDelete={() => { void handleDelete(); }}
        onDuplicate={handleDuplicate ? () => { void handleDuplicate(); } : undefined}
        actionItemRefs={actionItemRefs}
        onDeleteItems={onDeleteItems}
        onMoveItems={onMoveItems}
      />
    </>
  );
}

export const ItemBinTile = withContextMenu(ItemBinTileBody, 'ItemBinTile', { memo: true }) as typeof ItemBinTileBody;
