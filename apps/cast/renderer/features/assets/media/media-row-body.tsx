import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import type { MediaItemProps } from './media-bin-types';
import { useMediaContextActions } from './use-media-context-actions';
import { Label, ListRow, useContextMenuTrigger } from '@lumacast/ui';
import { MediaThumbnail } from './media-thumbnail';
import { MediaContextMenuItems } from './media-context-menu-items';
import { expectMedia, stopExpectingMedia } from '../../../contexts/expected-media-store';
import { useWorkbench } from '../../../contexts/workbench-context';
import { usePointerIntent } from '../../../hooks/use-pointer-intent';
import { handleCollectionItemShortcut, isCollectionContextMenuShortcut } from '@renderer/utils/collection-shortcuts';

export function MediaRowBody(props: MediaItemProps) {
  const { asset, isActive, onAssignLayer, onArmVideo } = props;
  const { handleReplaceSource, handleDelete: handleDeleteSingle } = useMediaContextActions(asset);
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger({ onDelete: () => { void handleDelete().catch(() => undefined); } });
  const {
    state: { programMode, programSingleSurface },
    actions: { setProgramSingleSurface },
  } = useWorkbench();

  // Audio starts at once, so there is nothing to load ahead for it.
  const isLoadedAhead = asset.type !== 'audio' && !props.liveLocked;
  const pointerIntent = usePointerIntent(() => { if (isLoadedAhead) expectMedia(asset.id); }, () => stopExpectingMedia(asset.id));

  async function handleDelete() {
    if (props.onDeleteResource) {
      await props.onDeleteResource(asset.id);
      return;
    }
    await handleDeleteSingle();
  }

  function handleAssignLayer(event: React.MouseEvent<HTMLElement>) {
    const modifiers = { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
    const selectionOnly = props.onSelectionClick?.(asset.id, modifiers) ?? false;
    if (selectionOnly) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (props.liveLocked) return;
    if ((asset.type === 'video') && programMode === 'single' && programSingleSurface !== 'program') {
      setProgramSingleSurface('program');
    }
    if (asset.type === 'video') {
      onArmVideo(asset.id);
      return;
    }
    onAssignLayer(asset.id);
  }

  return (
    <>
      <ListRow
        selected={isActive || Boolean(props.isResourceSelected)}
        onClick={handleAssignLayer}
        surfaceRef={triggerRef}
        surfaceProps={{
          ...triggerHandlers,
          ...pointerIntent,
          'data-shortcut-id': asset.id,
          onKeyDown: (event) => {
            if (!handleCollectionItemShortcut(event, { onToggle: () => { props.onSelectionClick?.(asset.id, { ctrlKey: true }); } })) {
              triggerHandlers.onKeyDown(event);
            }
          },
          onContextMenuCapture: () => props.onContextMenuTarget?.(asset.id),
          onKeyDownCapture: (event) => {
            if (isCollectionContextMenuShortcut(event)) props.onContextMenuTarget?.(asset.id);
          },
          onTouchStartCapture: () => props.onContextMenuTarget?.(asset.id),
        }}
      >
        <ListRow.Leading>
          <div className="relative size-8 overflow-hidden rounded-control bg-secondary">
            <MediaThumbnail asset={asset} />
          </div>
        </ListRow.Leading>
        <ListRow.Content>
          <Label.md>{asset.name}</Label.md>
          <span className="text-annotation uppercase text-tertiary">{asset.type}</span>
        </ListRow.Content>
      </ListRow>
      <MediaContextMenuItems
        onReplaceSource={() => { void handleReplaceSource().catch(() => undefined); }}
        onDelete={() => { void handleDelete().catch(() => undefined); }}
      />
    </>
  );
}

export const MediaRow = withContextMenu(MediaRowBody, 'MediaRow');
