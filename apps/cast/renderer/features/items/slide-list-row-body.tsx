import { Play } from '@phosphor-icons/react';
import type { CSSProperties, HTMLAttributes, Ref } from 'react';
import type { Id } from '@lumacast/kernel';
import type { RenderScene } from '@lumacast/composition';
import { cn, ContextMenu, useContextMenuTrigger } from '@lumacast/ui';
import { LazySceneStage } from '@renderer/components/display/lazy-scene-stage';
import { SceneFrame } from '@renderer/components/display/scene-frame';
import { Thumbnail } from '@renderer/components/display/thumbnail';
import { useScrollAreaActiveItem } from '@renderer/components/layout/use-scroll-active-item';
import type { SlideBrowserIntegrations } from './slide-browser-integrations';
import { useProjectContent } from '../../contexts/use-project-content';
import { getLabelColors } from '../../utils/label-colors';
import type { OutlineSlideRow } from './use-slide-list-view';

export interface SlideOutlineRowProps extends SlideBrowserIntegrations {
  row: OutlineSlideRow;
  scene: RenderScene;
  isFocused: boolean;
  isSelected: boolean;
  onSelect: (index: number) => void;
  onOpen: (index: number) => void;
  onRangeSelect: (index: number, extendRange: boolean, toggleSelection?: boolean) => void;
  actionSlideIds: Id[];
  containerRef?: Ref<HTMLDivElement>;
  containerStyle?: CSSProperties;
  dragging?: boolean;
  dragHandleProps?: HTMLAttributes<HTMLElement>;
  overlay?: boolean;
}

export function SlideOutlineRowBody({ row, scene, isFocused, isSelected, onSelect, onOpen, onRangeSelect, actionSlideIds, renderBindingsBadge, renderActionsMenu, containerRef, containerStyle, dragging = false, dragHandleProps, overlay = false }: SlideOutlineRowProps) {
  const { slides, slideTagsById } = useProjectContent();
  const slideOwned = Boolean(row.slide.runtimeBlank) || slides.some((slide) => slide.id === row.slide.id);
  const tagColors = getLabelColors(row.slide.tagId ? slideTagsById.get(row.slide.tagId)?.colorKey ?? null : null);
  const activeRef = useScrollAreaActiveItem<HTMLDivElement>(isFocused && !overlay);
  const { ref: triggerRef, onContextMenu: triggerContextMenu, ...triggerHandlers } = useContextMenuTrigger({ disabled: overlay || !slideOwned });

  function handleSelect(event: React.MouseEvent<HTMLElement>) {
    const toggleSelection = event.metaKey || event.ctrlKey;
    onRangeSelect(row.index, event.shiftKey, toggleSelection);
    if (!event.shiftKey && !toggleSelection) onSelect(row.index);
  }

  return (
    <>
      <Thumbnail.Row
        {...triggerHandlers}
        {...dragHandleProps}
        ref={(node) => {
          activeRef.current = node;
          triggerRef(node);
          if (typeof containerRef === 'function') containerRef(node);
          else if (containerRef) containerRef.current = node;
        }}
        style={containerStyle}
        onClick={overlay ? undefined : handleSelect}
        onContextMenu={overlay ? undefined : triggerContextMenu}
        onDoubleClick={overlay ? undefined : (event) => { if (!event.shiftKey && !event.metaKey && !event.ctrlKey) onOpen(row.index); }}
        variant="slide"
        selected={isSelected}
        className={cn('select-none bg-transparent', row.slide.runtimeBlank ? 'cursor-pointer' : dragging ? 'cursor-grabbing shadow-lg' : 'cursor-grab')}
      >
        <Thumbnail.Preview className="border-secondary">
          <SceneFrame width={scene.width} height={scene.height} className="bg-tertiary" stageClassName="absolute inset-0" checkerboard>
            {row.elements.length === 0 ? (
              <div className="absolute inset-0 grid place-items-center text-sm uppercase tracking-wider text-tertiary">Empty</div>
            ) : null}
            <LazySceneStage scene={scene} surface="list" className="absolute inset-0" />
          </SceneFrame>
        </Thumbnail.Preview>
        <Thumbnail.Body className="content-center" style={tagColors ?? undefined}>
          <span className="shrink-0 text-sm font-normal tabular-nums text-tertiary">{row.index + 1}</span>
          {row.slide.runtimeBlank ? <span className="ml-2 rounded-control bg-secondary px-1.5 text-xs text-secondary">Auto-generated</span> : null}
        </Thumbnail.Body>
        {row.state === 'live' ? (
          <Thumbnail.Overlay position="top-right" className="right-2 top-2">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-hairline bg-brand-solid text-on-solid shadow-sm"><Play className="size-icon-xs" /></span>
          </Thumbnail.Overlay>
        ) : null}
        <Thumbnail.Overlay position="bottom-left" className="bottom-2 left-2">{renderBindingsBadge(row.slide.id)}</Thumbnail.Overlay>
      </Thumbnail.Row>
      {slideOwned && !overlay ? (
        <ContextMenu.Portal><ContextMenu.Menu>{renderActionsMenu(actionSlideIds)}</ContextMenu.Menu></ContextMenu.Portal>
      ) : null}
    </>
  );
}
