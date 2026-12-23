import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import type { MediaItemProps } from './media-bin-types';
import { useMediaContextActions } from './use-media-context-actions';
import { useContextMenuTrigger, cn, Body } from '@lumacast/ui';
import { Thumbnail } from '../../../components/display/thumbnail';
import { MediaAssetIcon } from '../../../components/display/entity-icon';
import { MediaThumbnail } from './media-thumbnail';
import { MediaContextMenuItems } from './media-context-menu-items';
import { expectMedia, stopExpectingMedia } from '../../../contexts/expected-media-store';
import { useWorkbench } from '../../../contexts/workbench-context';
import { usePointerIntent } from '../../../hooks/use-pointer-intent';
import { CheckerboardBackdrop } from '../../../components/display/checkerboard-backdrop';
import { handleCollectionItemShortcut, isCollectionContextMenuShortcut } from '@renderer/utils/collection-shortcuts';

export function MediaTileBody(props: MediaItemProps) {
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

  function handleAssignLayer(event: React.MouseEvent<HTMLDivElement>) {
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
      <div
        {...triggerHandlers}
        {...pointerIntent}
        ref={triggerRef}
        tabIndex={-1}
        onContextMenuCapture={() => props.onContextMenuTarget?.(asset.id)}
        onKeyDownCapture={(event) => {
          if (isCollectionContextMenuShortcut(event)) props.onContextMenuTarget?.(asset.id);
        }}
        onTouchStartCapture={() => props.onContextMenuTarget?.(asset.id)}
        className="rounded-hairline focus-visible:ring-2 focus-visible:ring-brand"
      >
        <Thumbnail.Tile
          data-context-menu-delete-trigger=""
          data-shortcut-id={asset.id}
          onClick={handleAssignLayer}
          onKeyDown={(event) => {
            if (!handleCollectionItemShortcut(event, { onToggle: () => { props.onSelectionClick?.(asset.id, { ctrlKey: true }); } })) {
              triggerHandlers.onKeyDown(event);
            }
          }}
          selected={isActive || Boolean(props.isResourceSelected)}
          aspectRatio={asset.type === 'audio' ? 1 : undefined}
          className={cn(isActive ? 'ring-1 ring-brand' : '')}
        >
          <Thumbnail.Body>
            <CheckerboardBackdrop size={16} />
            <MediaThumbnail asset={asset} />
          </Thumbnail.Body>
          <Thumbnail.Caption>
            <div className="flex min-w-0 items-center gap-1 text-body-sm text-secondary">
              <MediaAssetIcon asset={asset} className="size-icon-sm shrink-0 text-tertiary" />
              <Body.sm className="truncate">{asset.name}</Body.sm>
            </div>
          </Thumbnail.Caption>
        </Thumbnail.Tile>
      </div>
      <MediaContextMenuItems
        onReplaceSource={() => { void handleReplaceSource().catch(() => undefined); }}
        onDelete={() => { void handleDelete().catch(() => undefined); }}
      />
    </>
  );
}

export const MediaTile = withContextMenu(MediaTileBody, 'MediaTile');
