import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import { useEffect, useRef } from 'react';
import { itemRefKey } from '../../contexts/use-project-content';
import { ItemIcon } from '../../components/display/entity-icon';
import { RenameField, type RenameFieldHandle } from '../../components/form/rename-field';
import { ListRow, useContextMenuTrigger } from '@lumacast/ui';
import { writeItemDragData } from '../../utils/item-drag';
import type { ItemLike, ItemProps } from './item-bin-types';
import { ItemContextMenuItems } from './item-context-menu-items';
import { useDeleteItem } from './use-delete-item';
import { useDuplicateItem } from './use-duplicate-item';

export function ItemBinRowBody<T extends ItemLike>({ item, itemRef, isSelected, isMultiSelected = false, isEditing, onRenameStarted, isFirst, isLast, onOpen, onRename, onMove, actionItemRefs, onDeleteItems, onMoveItems }: ItemProps<T>) {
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
      <ListRow
        selected={isSelected || isMultiSelected}
        onClick={handleOpen}
        surfaceRef={triggerRef}
        surfaceProps={{ ...triggerHandlers, 'data-deck-item-key': itemRefKey(itemRef), draggable: true, onDragStart: handleDragStart, className: 'cursor-grab' }}
      >
        <ListRow.Leading><ItemIcon entity={itemRef} /></ListRow.Leading>
        <ListRow.Content>
          <RenameField ref={renameRef} value={item.title} onValueChange={handleRename} className="text-label-sm" />
        </ListRow.Content>
      </ListRow>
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

export const ItemBinRow = withContextMenu(ItemBinRowBody, 'ItemBinRow', { memo: true }) as typeof ItemBinRowBody;
