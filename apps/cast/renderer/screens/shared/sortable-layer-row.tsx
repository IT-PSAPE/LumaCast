import { Eye, EyeSlash, Lock, LockOpen } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import type { SlideElement, TextElementPayload } from '@lumacast/composition';
import { useSortableItem } from '@renderer/components/layout/sortable-list';
import { Button, Input, Label, ListRow, cn, type ListRowSurfaceProps } from '@lumacast/ui';
import { compactText } from '@renderer/utils/slides';
import { ElementTypeIcon } from './element-type-icon';
import { isEditorListDragging } from './editor-list-navigation';
import type { SelectionModifiers } from '@lumacast/selection';

export function SortableLayerRow({
  element,
  isSelected,
  onSelect,
  onRename,
  onToggleVisibility,
  onToggleLock,
}: {
  element: SlideElement;
  isSelected: boolean;
  onSelect: (element: SlideElement, modifiers: SelectionModifiers) => void;
  onRename: (id: SlideElement['id'], name: string) => void | Promise<void>;
  onToggleVisibility: (id: SlideElement['id'], visible: boolean) => void | Promise<void>;
  onToggleLock: (id: SlideElement['id'], locked: boolean) => void | Promise<void>;
}) {
  const [isEditing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);

  const isHidden = element.payload.visible === false;
  const isLocked = element.payload.locked === true;
  // Editing suspends dragging outright: the name field lives inside the drag
  // activator, so a text selection would otherwise lift the row.
  const { containerRef, containerStyle, handleProps, isDragging } = useSortableItem(element.id, isEditing);

  useEffect(() => {
    if (!isEditing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [isEditing]);

  function startEditing() {
    settledRef.current = false;
    setDraftName(element.payload.name ?? '');
    setEditing(true);
  }

  function finishEditing(commit: boolean) {
    // Removing the input can fire blur after a keyboard commit or cancel.
    if (settledRef.current) return;
    settledRef.current = true;
    setEditing(false);
    if (commit && draftName !== (element.payload.name ?? '')) void onRename(element.id, draftName);
  }

  function handleRenameKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.repeat
      || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.getModifierState('AltGraph')) return;
    event.preventDefault();
    const row = event.currentTarget.closest<HTMLElement>('[role="button"]');
    finishEditing(event.key === 'Enter');
    queueMicrotask(() => {
      if (row?.isConnected && document.activeElement === document.body) row.focus({ preventScroll: true });
    });
  }

  // The ListRow surface is the single tab stop and carries the dnd-kit
  // attributes and pointer/touch listeners. The lock/hide controls are
  // ListRow actions rendered beside that surface, so their pointer and key
  // events never reach the activator.
  const { onKeyDown: dragKeyDown, ...dragActivatorProps } = handleProps as ListRowSurfaceProps;

  // Enter activates the surface, Space lifts the row, and Shift+Space toggles
  // one layer using the same selection path as Ctrl/Cmd+click.
  function handleKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (isEditing || event.target !== event.currentTarget) return;
    if (isDragging || isEditorListDragging()) {
      // Suppress row activation but let Space and Escape reach the drag sensor.
      if (event.key === ' ' || event.key === 'Enter') event.preventDefault();
      return;
    }
    if (event.nativeEvent.isComposing || event.key === 'Dead' || event.nativeEvent.getModifierState?.('AltGraph')) return;
    if (event.key === 'F2' && !event.repeat && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      startEditing();
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.repeat || event.altKey || event.metaKey || event.ctrlKey || (event.key === 'Enter' && event.shiftKey)) {
      event.preventDefault();
      return;
    }
    if (event.key === ' ' && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      onSelect(element, { ctrlKey: true });
      return;
    }
    if (event.key === ' ') {
      dragKeyDown?.(event);
      event.preventDefault();
    }
  }

  return (
    <div ref={containerRef} style={containerStyle} className="group" data-layer-id={element.id}>
      <ListRow
        density="compact"
        selected={isSelected}
        actions="always"
        onClick={(event) => { if (!isEditing && !isDragging) onSelect(element, event); }}
        className={cn(isHidden && 'opacity-50')}
        surfaceProps={{ ...dragActivatorProps, onKeyDown: handleKeyDown, className: isEditing ? undefined : 'cursor-grab active:cursor-grabbing' }}
      >
        <ListRow.Leading>
          <ElementTypeIcon type={element.type} />
        </ListRow.Leading>
        <ListRow.Content>
          {isEditing ? (
            <Input
              size="sm"
              aria-label="Layer name"
              ref={inputRef}
              value={draftName}
              placeholder={defaultTitle(element)}
              onChange={(event) => setDraftName(event.target.value)}
              onClick={(event) => event.stopPropagation()}
              onBlur={() => finishEditing(true)}
              onKeyDown={handleRenameKeyDown}
              className="flex-1"
            />
          ) : (
            <Label.md onDoubleClick={startEditing}>{elementTitle(element)}</Label.md>
          )}
        </ListRow.Content>
        <ListRow.Actions>
          <Button.Icon
            variant="ghost"
            size="sm"
            label={isLocked ? 'Unlock layer' : 'Lock layer'}
            className={cn(
              'text-tertiary',
              isLocked ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
            )}
            onClick={(event) => { event.stopPropagation(); void onToggleLock(element.id, !isLocked); }}
          >
            {isLocked ? <Lock /> : <LockOpen />}
          </Button.Icon>
          <Button.Icon
            variant="ghost"
            size="sm"
            label={isHidden ? 'Show layer' : 'Hide layer'}
            className={cn(
              'text-tertiary',
              isHidden ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
            )}
            onClick={(event) => { event.stopPropagation(); void onToggleVisibility(element.id, isHidden); }}
          >
            {isHidden ? <EyeSlash /> : <Eye />}
          </Button.Icon>
        </ListRow.Actions>
      </ListRow>
    </div>
  );
}

function elementTitle(element: SlideElement): string {
  const custom = element.payload.name?.trim();
  if (custom) return compactText(custom, 32);
  return defaultTitle(element);
}

function defaultTitle(element: SlideElement): string {
  if (element.type !== 'text') return capitalize(element.type);
  const payload = element.payload as TextElementPayload;
  const rawText = String(payload.text ?? '').trim();
  if (!rawText) return 'Text';
  return compactText(rawText, 32);
}

function capitalize(value: string): string {
  if (!value) return value;
  return `${value[0].toUpperCase()}${value.slice(1)}`;
}
