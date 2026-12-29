import type { CSSProperties, HTMLAttributes, Ref } from 'react';
import { useRef } from 'react';
import type { PlaylistItemEntry } from '@lumacast/composition';
import { getPlaylistEntryItemRef } from '@lumacast/composition';
import { useNavigation } from '../../contexts/navigation-context';
import { useSlideActions } from '../../contexts/slide-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { ContextMenu, ListRow, useContextMenuTrigger, useConfirm } from '@lumacast/ui';
import { RenameField, type RenameFieldHandle } from '../../components/form/rename-field';
import { ItemIcon } from '../../components/display/entity-icon';
import type { RowDragProps } from './row-drag-props';
import type { PlaylistRowSelectionProps } from './row-selection-props';
import { handleCollectionItemShortcut } from '@renderer/utils/collection-shortcuts';

interface PlaylistItemRowBodyProps extends RowDragProps, PlaylistRowSelectionProps {
  row: PlaylistItemEntry;
  containerRef?: Ref<HTMLDivElement>;
  containerStyle?: CSSProperties;
  dragging?: boolean;
  dragHandleProps?: HTMLAttributes<HTMLElement>;
  overlay?: boolean;
}

export function PlaylistItemRowBody({
  row,
  onDragOver,
  onDrop,
  containerRef,
  containerStyle,
  dragging = false,
  dragHandleProps,
  overlay = false,
  isMultiSelected = false,
  actionRows,
  onSelectionClick,
  onRemoveRows,
  onMoveRows,
}: PlaylistItemRowBodyProps) {
  const { currentPlaylistRows, currentPlaylistEntryId, renameItem, movePlaylistRow, removePlaylistRow } = useNavigation();
  const { selectPlaylistEntry } = useSlideActions();
  const { resolveItemRef } = useProjectContent();
  const confirm = useConfirm();
  const renameRef = useRef<RenameFieldHandle>(null);
  const itemRef = getPlaylistEntryItemRef(row);
  const item = resolveItemRef(itemRef);
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger({
    disabled: overlay,
    onDelete: overlay ? undefined : () => {
      if (actionRows && actionRows.length > 1) void onRemoveRows?.(actionRows);
      else void handleRemove();
    },
  });

  const isSelected = row.id === currentPlaylistEntryId;
  const index = currentPlaylistRows.findIndex((candidate) => candidate.id === row.id);
  const isFirst = index <= 0;
  const isLast = index === -1 || index === currentPlaylistRows.length - 1;
  const targets = actionRows?.length ? actionRows : [row];
  const isGroup = targets.length > 1;

  function handleSelect(event: React.MouseEvent<HTMLElement>) {
    if (onSelectionClick?.(row.id, event)) return;
    selectPlaylistEntry(row.id);
  }

  function handleRename(name: string) {
    // renameItem rejects when the item no longer exists (#214), which a
    // rename field commit can race with a concurrent delete. The failure has
    // already been reported by mutatePatch, so absorb the rethrow here.
    void renameItem(itemRef, name).catch(() => undefined);
  }

  async function handleRemove() {
    const ok = await confirm({
      title: `Remove "${item?.title ?? 'item'}" from playlist?`,
      description: 'The item itself is not deleted — only this playlist entry is removed.',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    // removePlaylistRow rejects when the row no longer exists (#214), which
    // this context-menu action can race with a concurrent delete. mutatePatch
    // has already reported the failure, so absorb the rethrow here.
    if (ok) await removePlaylistRow(row.id).catch(() => undefined);
  }

  if (!item) return null;

  return (
    <>
      {/* The wrapper only positions the row for dnd-kit; the ListRow surface is the single tab stop and carries every handler. */}
      <div ref={containerRef} style={containerStyle}>
        <ListRow
          density="compact"
          selected={isSelected || isMultiSelected}
          onClick={overlay ? undefined : handleSelect}
          className={dragging ? 'shadow-popover' : undefined}
          surfaceRef={triggerRef}
          surfaceProps={{
            ...dragHandleProps,
            ...triggerHandlers,
            'aria-current': isSelected ? 'true' : 'false',
            'data-playlist-row-id': row.id,
            'data-shortcut-id': row.id,
            onKeyDown: (event) => {
              if (handleCollectionItemShortcut(event, {
                onToggle: () => { onSelectionClick?.(row.id, { ctrlKey: true }); },
                onRename: () => renameRef.current?.startEditing(),
              })) return;
              // Space lifts the row (dnd-kit); Enter stays the ListRow's select.
              if (event.key === ' ' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.target === event.currentTarget) {
                dragHandleProps?.onKeyDown?.(event);
              }
              triggerHandlers.onKeyDown(event);
            },
            onDragOver,
            onDrop,
            className: dragging ? 'cursor-grabbing' : 'cursor-grab active:cursor-grabbing',
          }}
        >
          <ListRow.Leading><ItemIcon entity={itemRef} className="shrink-0" /></ListRow.Leading>
          <ListRow.Content><RenameField ref={renameRef} value={item.title} onValueChange={handleRename} className="text-label-sm" /></ListRow.Content>
        </ListRow>
      </div>
      {!overlay ? (
        <ContextMenu.Portal>
          <ContextMenu.Menu>
            {isGroup ? (
              <>
                <ContextMenu.Item onSelect={() => { void onMoveRows?.(targets, 'up'); }}>Move up</ContextMenu.Item>
                <ContextMenu.Item onSelect={() => { void onMoveRows?.(targets, 'down'); }}>Move down</ContextMenu.Item>
                <ContextMenu.Separator />
                <ContextMenu.Item variant="destructive" onSelect={() => { void onRemoveRows?.(targets); }}>
                  Remove {targets.length} rows from playlist
                </ContextMenu.Item>
              </>
            ) : (
              <>
                <ContextMenu.Item disabled={isFirst} onSelect={() => {
                  // movePlaylistRow rejects when the row no longer exists (#214),
                  // which a context-menu action can race with a concurrent delete.
                  // mutatePatch has already reported the failure, so absorb the
                  // rethrow here.
                  void movePlaylistRow(row.id, index - 1).catch(() => undefined);
                }}>Move up</ContextMenu.Item>
                <ContextMenu.Item disabled={isLast} onSelect={() => {
                  // See "Move up" above: same race, same absorption.
                  void movePlaylistRow(row.id, index + 1).catch(() => undefined);
                }}>Move down</ContextMenu.Item>
                <ContextMenu.Separator />
                <ContextMenu.Item onSelect={() => { renameRef.current?.startEditing(); }}>Rename</ContextMenu.Item>
                <ContextMenu.Item variant="destructive" onSelect={() => { void handleRemove(); }}>Remove from playlist</ContextMenu.Item>
              </>
            )}
          </ContextMenu.Menu>
        </ContextMenu.Portal>
      ) : null}
    </>
  );
}
