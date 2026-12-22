import { withContextMenu } from '@renderer/components/layout/with-context-menu';
import { Play } from '@phosphor-icons/react';
import type { CSSProperties, HTMLAttributes, Ref } from 'react';
import type { Id } from '@lumacast/kernel';
import { ContextMenu, useContextMenuTrigger } from '@lumacast/ui';
import { LazySceneStage } from '@renderer/components/display/lazy-scene-stage';
import { SceneFrame } from '@renderer/components/display/scene-frame';
import { Thumbnail } from '@renderer/components/display/thumbnail';
import { useScrollAreaActiveItem } from '@renderer/components/layout/use-scroll-active-item';
import type { SlideBrowserIntegrations } from './slide-browser-integrations';
import type { RenderScene } from '@lumacast/composition';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { getLabelColors } from '@renderer/utils/label-colors';
import { useSlideRowKeyboard } from '@renderer/hooks/use-slide-row-keyboard';
import { focusShowSlideBrowser } from '@renderer/utils/keyboard-shortcut-target';

export interface SlideGridTileProps extends SlideBrowserIntegrations {
  slideId: Id;
  index: number;
  scene: RenderScene;
  selected: boolean;
  focused: boolean;
  isLive: boolean;
  isEmpty: boolean;
  isGenerated?: boolean;
  onActivate: (index: number) => void;
  onFocus: (index: number) => void;
  onRangeSelect: (index: number, extendRange: boolean, toggleSelection?: boolean) => void;
  actionSlideIds: Id[];
  containerRef?: Ref<HTMLDivElement>;
  containerStyle?: CSSProperties;
  dragging?: boolean;
  dragHandleProps?: HTMLAttributes<HTMLElement>;
  overlay?: boolean;
}

export function SlideGridTileBody({
  slideId,
  index,
  scene,
  selected,
  focused,
  isLive,
  isEmpty,
  isGenerated = false,
  onActivate,
  onFocus,
  onRangeSelect,
  actionSlideIds,
  renderBindingsBadge,
  renderActionsMenu,
  containerRef,
  containerStyle,
  dragging = false,
  dragHandleProps,
  overlay = false,
}: SlideGridTileProps) {
  const { slides, slideTagsById } = useProjectContent();
  const slide = slides.find((entry) => entry.id === slideId);
  const tagColors = getLabelColors(slide?.tagId ? slideTagsById.get(slide.tagId)?.colorKey ?? null : null);
  const activeRef = useScrollAreaActiveItem<HTMLDivElement>(focused && !overlay);
  const { ref: triggerRef, onContextMenu: triggerContextMenu, ...triggerHandlers } = useContextMenuTrigger({ disabled: overlay });
  const handleKeyDown = useSlideRowKeyboard({
    onKeyDown: triggerHandlers.onKeyDown,
    dragKeyDown: dragHandleProps?.onKeyDown,
    onSelect: (toggle) => {
      onRangeSelect(index, false, toggle);
      if (!toggle) onFocus(index);
    },
  });

  function handleClick(event: React.MouseEvent<HTMLElement>) {
    const toggleSelection = event.metaKey || event.ctrlKey;
    onRangeSelect(index, event.shiftKey, toggleSelection);
    if (event.shiftKey || toggleSelection) return;
    onActivate(index);
    focusShowSlideBrowser(event.currentTarget);
  }

  function handleDoubleClick(event: React.MouseEvent<HTMLElement>) {
    if (event.shiftKey || event.metaKey || event.ctrlKey) return;
    onFocus(index);
  }

  function handleContextMenu(event: React.MouseEvent<HTMLElement>) {
    // Right-click only opens the context menu — it must not activate the
    // slide. Operators routinely right-click on slides they have NOT staged
    // (to attach automation, delete, etc.), and switching the live slide
    // out from under them would be destructive.
    triggerContextMenu(event);
  }

  return (
    <>
      <Thumbnail.Tile
        {...triggerHandlers}
        {...dragHandleProps}
        data-show-slide={overlay ? undefined : slideId}
        aria-current={isLive && !overlay ? 'step' : undefined}
        onKeyDown={handleKeyDown}
        ref={(node) => {
          activeRef.current = node;
          triggerRef(node);
          if (typeof containerRef === 'function') containerRef(node);
          else if (containerRef) containerRef.current = node;
        }}
        style={containerStyle}
        onClick={overlay ? undefined : handleClick}
        onContextMenu={overlay ? undefined : handleContextMenu}
        onDoubleClick={overlay ? undefined : handleDoubleClick}
        selected={selected}
        variant="slide"
        className={isGenerated ? 'select-none cursor-pointer' : dragging ? 'select-none cursor-grabbing shadow-lg' : 'select-none cursor-grab'}
      >
        <Thumbnail.Body>
          <SceneFrame
            width={scene.width}
            height={scene.height}
            className="bg-tertiary"
            stageClassName="absolute inset-0"
            checkerboard
          >
            {isEmpty ? (
              <div className="absolute inset-0 z-10 grid place-items-center text-annotation uppercase text-tertiary">
                Empty
              </div>
            ) : null}
            <LazySceneStage scene={scene} surface="list" className="absolute inset-0" />
          </SceneFrame>
        </Thumbnail.Body>
        {isLive ? (
          <Thumbnail.Overlay position="top-left">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-hairline bg-brand-solid text-on-solid shadow-sm">
              <Play className="size-icon-sm" />
            </span>
          </Thumbnail.Overlay>
        ) : null}
        <Thumbnail.Overlay position="top-right">
          {renderBindingsBadge(slideId)}
        </Thumbnail.Overlay>
        <Thumbnail.Caption className="border-secondary py-0.5" style={tagColors ?? undefined}>
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 text-body-sm tabular-nums text-tertiary">{index + 1}</span>
            {isGenerated ? <span className="rounded-control bg-secondary px-1.5 text-body-sm text-secondary">Auto-generated</span> : null}
          </div>
        </Thumbnail.Caption>
      </Thumbnail.Tile>
      {!overlay ? (
        <ContextMenu.Portal>
          <ContextMenu.Menu>
            {renderActionsMenu(actionSlideIds)}
          </ContextMenu.Menu>
        </ContextMenu.Portal>
      ) : null}
    </>
  );
}

export const SlideGridTile = withContextMenu(SlideGridTileBody, 'SlideGridTile', { memo: true, bypass: (props) => Boolean(props.overlay) });
