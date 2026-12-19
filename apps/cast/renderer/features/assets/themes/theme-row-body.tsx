import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import { useRef } from 'react';
import { RenameField, type RenameFieldHandle } from '../../../components/form/rename-field';
import { ListRow, useContextMenuTrigger } from '@lumacast/ui';
import { useThemeEditor } from '../../../contexts/asset-editor/asset-editor-context';
import type { ThemeItemProps } from './theme-bin-types';
import { ThemeContextMenuItems } from './theme-context-menu-items';
import { useDeleteTheme } from './use-delete-theme';
import { handleCollectionItemShortcut, isCollectionContextMenuShortcut } from '@renderer/utils/collection-shortcuts';

export function ThemeRowBody(props: ThemeItemProps) {
  const { theme, themeType, onApply, isResourceSelected, onSelectionClick, onContextMenuTarget, onDeleteResource, onDuplicateResource } = props;
  const { renameTheme, duplicateTheme } = useThemeEditor();
  const renameRef = useRef<RenameFieldHandle>(null);
  const deleteTheme = useDeleteTheme(theme);
  const handleDelete = () => onDeleteResource ? Promise.resolve(onDeleteResource(theme)) : deleteTheme();
  const handleDuplicate = () => onDuplicateResource ? Promise.resolve(onDuplicateResource(theme)) : Promise.resolve(duplicateTheme(theme.id));
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger({ onDelete: () => { void handleDelete().catch(() => undefined); } });

  function handleClick(event: React.MouseEvent<HTMLElement>) {
    const modifiers = { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
    if (onSelectionClick?.(theme.id, modifiers)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onApply(theme);
  }

  function handleRename(next: string) {
    renameTheme(theme.id, next);
  }

  return (
    <>
      <ListRow
        selected={Boolean(isResourceSelected)}
        onClick={handleClick}
        surfaceRef={triggerRef}
        surfaceProps={{
          ...triggerHandlers,
          'data-shortcut-id': theme.id,
          onKeyDown: (event) => {
            if (!handleCollectionItemShortcut(event, {
              onToggle: () => { onSelectionClick?.(theme.id, { ctrlKey: true }); },
              onRename: () => renameRef.current?.startEditing(),
              onDuplicate: () => { void handleDuplicate().catch(() => undefined); },
            })) triggerHandlers.onKeyDown(event);
          },
          onContextMenuCapture: () => onContextMenuTarget?.(theme.id),
          onKeyDownCapture: (event) => {
            if (isCollectionContextMenuShortcut(event)) onContextMenuTarget?.(theme.id);
          },
          onTouchStartCapture: () => onContextMenuTarget?.(theme.id),
        }}
      >
        <ListRow.Content>
          <RenameField ref={renameRef} value={theme.name} onValueChange={handleRename} className="text-label-sm" />
        </ListRow.Content>
      </ListRow>
      <ThemeContextMenuItems
        theme={theme}
        themeType={themeType}
        renameRef={renameRef}
        onDelete={() => { void handleDelete().catch(() => undefined); }}
        onDuplicate={() => { void handleDuplicate().catch(() => undefined); }}
      />
    </>
  );
}

export const ThemeRow = withContextMenu(ThemeRowBody, 'ThemeRow', { memo: true });
