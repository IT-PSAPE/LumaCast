import { type ComponentProps } from 'react';
import { useSortableItem } from '@renderer/components/layout/sortable-list';
import { SlideGridTile } from './slide-grid-tile-body';

export function SortableSlideGridTile(props: ComponentProps<typeof SlideGridTile>) {
  const { containerRef, containerStyle, isDragging, handleProps } = useSortableItem(props.slideId, props.isGenerated ? { draggable: true, droppable: true } : false);
  return (
    <SlideGridTile
      {...props}
      containerRef={containerRef}
      containerStyle={containerStyle}
      dragging={isDragging}
      dragHandleProps={handleProps}
    />
  );
}
