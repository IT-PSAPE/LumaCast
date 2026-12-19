// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Slide } from '@lumacast/composition';
import { SortableList } from '../../../apps/cast/renderer/components/layout/sortable-list';
import { ItemEditorSlideListItem } from '../../../apps/cast/renderer/screens/item-editor/item-editor-slide-list-item';

vi.mock('../../../apps/cast/renderer/screens/item-editor/screen-context', () => ({
  useItemEditorScreen: () => ({
    state: { currentSlide: null, currentSlideIndex: 0, browsedLiveSlideId: null },
    actions: { getSlideElements: () => [], getThumbnailScene: () => ({ width: 1920, height: 1080 }) },
  }),
}));
vi.mock('../../../apps/cast/renderer/screens/item-editor/slide-tile-body', () => ({
  SlideTileBody: ({ slideId, dragHandleProps }: {
    slideId: string; dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
  }) => <div data-testid={slideId} {...dragHandleProps} />,
}));
afterEach(cleanup);

it('exposes a drag handle only for authored slides in the editor', () => {
  const slides = [{ id: 'start', runtimeBlank: 'start' }, { id: 'a' }, { id: 'end', runtimeBlank: 'end' }] as Slide[];
  render(
    <SortableList.Root ids={slides.map(slide => slide.id)} onDragStart={vi.fn()} onDragEnd={vi.fn()} onDragCancel={vi.fn()}>
      {slides.map((slide, index) => (
        <ItemEditorSlideListItem key={slide.id} slide={slide} index={index} isSelected={false}
          actionSlideIds={[slide.id]} onSelect={vi.fn()} />
      ))}
    </SortableList.Root>,
  );
  expect(screen.getByTestId('a').getAttribute('aria-roledescription')).toBe('sortable');
  expect(screen.getByTestId('start').hasAttribute('aria-roledescription')).toBe(false);
  expect(screen.getByTestId('end').hasAttribute('aria-roledescription')).toBe(false);
});
