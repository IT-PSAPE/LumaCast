import { Play } from '@phosphor-icons/react';
import type { CSSProperties, HTMLAttributes, Ref } from 'react';
import type { Id } from '@lumacast/kernel';
import type { RenderScene } from '@lumacast/composition';
import { ContextMenu, useContextMenuTrigger } from '@lumacast/ui';
import { Thumbnail } from '../../components/display/thumbnail';
import { SceneFrame } from '@renderer/components/display/scene-frame';
import { LazySceneStage } from '@renderer/components/display/lazy-scene-stage';
import { useScrollAreaActiveItem } from '@renderer/components/layout/use-scroll-active-item';
import { useProjectContent } from '../../contexts/use-project-content';
import { getLabelColors } from '../../utils/label-colors';
import { SlideActionsMenu } from '../shared/slide-actions-menu';
import { useSlideRowKeyboard } from '@renderer/hooks/use-slide-row-keyboard';

export interface SlideTileProps {
  slideId: Id;
  scene: RenderScene;
  index: number;
  isActive: boolean;
  isSelected: boolean;
  isLive: boolean;
  isEmpty: boolean;
  isGenerated?: boolean;
  actionSlideIds: Id[];
  onSelect: (extendRange: boolean, toggleSelection?: boolean) => void;
  containerRef?: Ref<HTMLDivElement>;
  containerStyle?: CSSProperties;
  dragging?: boolean;
  dragHandleProps?: HTMLAttributes<HTMLElement>;
  overlay?: boolean;
}

export function SlideTileBody({ slideId, scene, index, isActive, isSelected, isLive, isEmpty, isGenerated = false, actionSlideIds, onSelect, containerRef, containerStyle, dragging = false, dragHandleProps, overlay = false }: SlideTileProps) {
  const { slides, slideTagsById } = useProjectContent();
  const slide = slides.find((entry) => entry.id === slideId);
  const tagColors = getLabelColors(slide?.tagId ? slideTagsById.get(slide.tagId)?.colorKey ?? null : null);
  const activeRef = useScrollAreaActiveItem<HTMLDivElement>(isActive && !overlay);
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger({ disabled: overlay });
  const handleKeyDown = useSlideRowKeyboard({
    onKeyDown: triggerHandlers.onKeyDown,
    dragKeyDown: dragHandleProps?.onKeyDown,
    onSelect: (toggle) => onSelect(false, toggle),
  });

  return (
    <>
      <Thumbnail.Tile
        data-shortcut-id={overlay ? undefined : slideId}
        {...triggerHandlers}
        {...dragHandleProps}
        onKeyDown={handleKeyDown}
        ref={(node) => {
          activeRef.current = node;
          triggerRef(node);
          if (typeof containerRef === 'function') containerRef(node);
          else if (containerRef) containerRef.current = node;
        }}
        style={containerStyle}
        className={isGenerated ? 'select-none cursor-pointer' : dragging ? 'select-none cursor-grabbing shadow-lg' : 'select-none cursor-grab active:cursor-grabbing'}
        onClick={overlay ? undefined : (event) => onSelect(event.shiftKey, event.metaKey || event.ctrlKey)}
        onDoubleClick={overlay ? undefined : (event) => { if (!event.shiftKey && !event.metaKey && !event.ctrlKey) onSelect(false); }}
        selected={isSelected}
      >
        <Thumbnail.Body>
          <SceneFrame width={scene.width} height={scene.height} className="bg-tertiary" stageClassName="absolute inset-0" checkerboard>
            {isEmpty ? <div className="absolute inset-0 z-10 grid place-items-center text-annotation uppercase text-tertiary">Empty</div> : null}
            <LazySceneStage scene={scene} surface="list" className="absolute inset-0" />
          </SceneFrame>
        </Thumbnail.Body>
        {isLive ? (
          <Thumbnail.Overlay position="top-left">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-hairline bg-brand-solid text-on-solid shadow-sm"><Play className="size-icon-sm" /></span>
          </Thumbnail.Overlay>
        ) : null}
        <Thumbnail.Caption style={tagColors ?? undefined}>
          <span className="shrink-0 text-label-sm font-semibold tabular-nums text-secondary">{index + 1}</span>
        </Thumbnail.Caption>
      </Thumbnail.Tile>
      {!overlay ? (
        <ContextMenu.Portal><ContextMenu.Menu><SlideActionsMenu slideIds={actionSlideIds} /></ContextMenu.Menu></ContextMenu.Portal>
      ) : null}
    </>
  );
}
