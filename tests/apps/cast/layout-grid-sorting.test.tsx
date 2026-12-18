// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClientRect } from '@dnd-kit/core';
import { SortableList, useSortableItem } from '../../../apps/cast/renderer/components/layout/sortable-list/sortable-list';
import { createVirtualizedGridSortingStrategy } from '../../../apps/cast/renderer/components/layout/sortable-list/virtualized-grid-sorting-strategy';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function rect(left: number, top: number): ClientRect {
  return { left, top, right: left + 100, bottom: top + 80, width: 100, height: 80 };
}
const rects = [rect(0, 0), rect(110, 0), rect(220, 0), rect(0, 90), rect(110, 90), rect(220, 90)];
const transform = (x: number, y: number) => ({ x, y, scaleX: 1, scaleY: 1 });

describe('virtualized grid sorting', () => {
  it('moves the active tile and shifts neighbors across row boundaries in both directions', () => {
    const strategy = createVirtualizedGridSortingStrategy({ columns: 3 });
    const move = (activeIndex: number, overIndex: number, index: number) =>
      strategy({ activeIndex, overIndex, index, rects, activeNodeRect: null });
    expect(move(0, 4, 0)).toEqual(transform(110, 90));
    expect(move(0, 4, 1)).toEqual(transform(-110, 0));
    expect(move(0, 4, 3)).toEqual(transform(220, -90));
    expect(move(0, 4, 5)).toEqual(transform(0, 0));
    expect(move(4, 0, 4)).toEqual(transform(-110, -90));
    expect(move(4, 0, 2)).toEqual(transform(-220, 90));
    expect(move(4, 0, 0)).toEqual(transform(110, 0));
  });

  it('handles unmeasured items, missing active rectangles and sparse row measurements', () => {
    const strategy = createVirtualizedGridSortingStrategy({ columns: 3 });
    // dnd-kit can leave unmeasured entries absent despite its ClientRect[] type.
    const sparse = [rects[0], undefined, rects[2], undefined, rects[4]] as unknown as ClientRect[];
    expect(strategy({ activeIndex: 1, overIndex: 4, index: 1, rects: sparse, activeNodeRect: rects[1] })).toBeNull();
    expect(strategy({ activeIndex: 1, overIndex: 4, index: 0, rects: sparse, activeNodeRect: null })).toBeNull();
    expect(strategy({ activeIndex: 1, overIndex: 4, index: 2, rects: sparse, activeNodeRect: rects[1] })).toEqual(transform(-110, 0));
    expect(strategy({ activeIndex: -1, overIndex: 1, index: 0, rects, activeNodeRect: null })).toBeNull();
    expect(strategy({ activeIndex: 0, overIndex: -1, index: 0, rects, activeNodeRect: null })).toBeNull();
    expect(createVirtualizedGridSortingStrategy({ columns: 0 })({ activeIndex: 0, overIndex: 1, index: 0, rects, activeNodeRect: null })).toBeNull();
    expect(strategy({ activeIndex: 0, overIndex: 1, index: 0, rects: [rects[0]], activeNodeRect: null })).toEqual(transform(100, 0));
  });
});

function CustomItem({ id, disabled = false }: { id: string; disabled?: boolean }) {
  const { containerRef, containerStyle, handleProps, isDragging } = useSortableItem(id, disabled);
  return <button ref={containerRef} style={containerStyle} {...handleProps} data-dragging={isDragging || undefined}>{id}</button>;
}

function VirtualKeyboardList({ initialIds, activeId, columns, renderedIds, onStart, onEnd, onCancel, onMoveToIndex, scrollToIndex, dragOverlay }: {
  initialIds: string[];
  activeId: string;
  columns?: number;
  renderedIds: string[];
  onStart: () => void;
  onEnd: () => void;
  onCancel: () => void;
  onMoveToIndex: (index: number) => void;
  scrollToIndex: (index: number) => void;
  dragOverlay?: React.ReactNode;
}) {
  const [ids, setIds] = useState(initialIds);
  const moveToIndex = (index: number) => {
    onMoveToIndex(index);
    setIds((current) => {
      const from = current.indexOf(activeId);
      if (from < 0) return current;
      const next = [...current];
      next.splice(from, 1);
      next.splice(index, 0, activeId);
      return next;
    });
  };
  return <SortableList.Root ids={ids} activeId={activeId} layout={columns ? 'grid' : 'vertical'}
    getItemLabel={(id) => id.toUpperCase()} virtualizedGrid={columns ? { columns } : null}
    virtualizedKeyboard={{ columns, onMoveToIndex: moveToIndex, scrollToIndex }}
    onDragStart={onStart} onDragEnd={onEnd} onDragCancel={onCancel} dragOverlay={dragOverlay}>
    {renderedIds.map((id) => <SortableList.Item key={id} id={id}>{id.toUpperCase()}</SortableList.Item>)}
  </SortableList.Root>;
}

describe('sortable list interaction', () => {
  it('exposes accessible handles and omits activators on disabled rows', () => {
    const view = render(<SortableList.Root ids={['a', 'b']} onDragStart={() => {}} onDragEnd={() => {}} onDragCancel={() => {}}>
      <SortableList.Item id="a">First</SortableList.Item><CustomItem id="b" disabled />
    </SortableList.Root>);
    expect(view.getByRole('button', { name: 'First' }).getAttribute('aria-roledescription')).toBe('sortable');
    expect(view.getByRole('button', { name: 'b' }).hasAttribute('aria-roledescription')).toBe(false);
  });

  it('starts a pointer drag only after the activation distance and drops over the target row', async () => {
    class TestPointerEvent extends MouseEvent {
      readonly isPrimary = true;
      readonly pointerId = 1;
      readonly pointerType = 'mouse';
    }
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.textContent === 'B' ? 90 : 0;
      return { ...rect(0, top), x: 0, y: top, toJSON: () => ({}) };
    });
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const view = render(<SortableList.Root ids={['a', 'b']} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={() => {}}>
      <SortableList.Item id="a">A</SortableList.Item><SortableList.Item id="b">B</SortableList.Item>
    </SortableList.Root>);
    const handle = view.getByRole('button', { name: 'A' });
    fireEvent.pointerDown(handle, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(document, { clientX: 21, clientY: 21 });
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.pointerMove(document, { clientX: 20, clientY: 40 });
    await waitFor(() => expect(onStart).toHaveBeenCalled());
    expect(handle.getAttribute('data-dragging')).toBe('true');
    fireEvent.pointerMove(document, { clientX: 20, clientY: 110 });
    fireEvent.pointerUp(document, { clientX: 20, clientY: 110 });
    await waitFor(() => expect(onEnd).toHaveBeenCalled());
    expect(onEnd.mock.calls[0][0].active.id).toBe('a');
    expect(onEnd.mock.calls[0][0].over?.id).toBe('b');
    expect(handle.hasAttribute('data-dragging')).toBe(false);
  });

  it('announces the target and drop for a nonvirtualized keyboard sort', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = ({ A: 0, B: 90, C: 180 } as Record<string, number>)[this.textContent ?? ''] ?? 0;
      return { ...rect(0, top), x: 0, y: top, toJSON: () => ({}) };
    });
    const onEnd = vi.fn();
    const view = render(<SortableList.Root ids={['a', 'b', 'c']} getItemLabel={(id) => id.toUpperCase()}
      onDragStart={() => {}} onDragEnd={onEnd} onDragCancel={() => {}}>
      {['a', 'b', 'c'].map((id) => <SortableList.Item key={id} id={id}>{id.toUpperCase()}</SortableList.Item>)}
    </SortableList.Root>);
    const handle = view.getByRole('button', { name: 'A' });
    act(() => handle.focus());
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
    await waitFor(() => expect(view.getByRole('status').textContent).toBe('Picked up A. Current position 1 of 3.'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
    await waitFor(() => expect(view.getByRole('status').textContent).toBe('Moving A to position 2 of 3, before C.'));
    fireEvent.keyDown(document, { key: ' ', code: 'Space' });
    await waitFor(() => expect(onEnd).toHaveBeenCalled());
    expect(onEnd.mock.calls[0][0].over?.id).toBe('b');
    await waitFor(() => expect(view.getByRole('status').textContent).toBe('Dropped A at position 2 of 3, before C.'));
  });

  it('moves virtualized keyboard targets and cancels the gesture', async () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onCancel = vi.fn();
    const onMoveToIndex = vi.fn();
    const scrollToIndex = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ ...rect(0, 0), x: 0, y: 0, toJSON: () => ({}) }));
    const view = render(<VirtualKeyboardList initialIds={['a', 'b', 'c', 'd', 'e']} activeId="a" columns={2}
      renderedIds={['a', 'b']} onStart={onStart} onEnd={onEnd} onCancel={onCancel}
      onMoveToIndex={onMoveToIndex} scrollToIndex={scrollToIndex} dragOverlay={<span>Floating</span>} />);
    const handle = view.getByRole('button', { name: 'A' });
    act(() => handle.focus());
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
    await waitFor(() => expect(onStart).toHaveBeenCalled());
    expect(document.querySelector('[data-drag-overlay-root]')?.textContent).toBe('Floating');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    for (const code of ['ArrowLeft', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowUp']) {
      fireEvent.keyDown(document, { key: code, code });
    }
    expect(onMoveToIndex.mock.calls.map(([index]) => index)).toEqual([1, 3, 1]);
    expect(scrollToIndex.mock.calls.map(([index]) => index)).toEqual([1, 3, 1]);
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
    await waitFor(() => expect(view.getByRole('status').textContent).toBe('Cancelled dragging A.'));
    expect(onEnd).not.toHaveBeenCalled();
  });
  it('moves a vertical keyboard target within bounds and completes the drop', async () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onMoveToIndex = vi.fn();
    const scrollToIndex = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ ...rect(0, 0), x: 0, y: 0, toJSON: () => ({}) }));
    const view = render(<VirtualKeyboardList initialIds={['a', 'b', 'c']} activeId="b" renderedIds={['b']}
      onStart={onStart} onEnd={onEnd} onCancel={() => {}} onMoveToIndex={onMoveToIndex} scrollToIndex={scrollToIndex} />);
    const handle = view.getByRole('button', { name: 'B' });
    act(() => handle.focus());
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
    await waitFor(() => expect(onStart).toHaveBeenCalled());
    await waitFor(() => expect(view.getByRole('status').textContent).toBe('Picked up B. Current position 2 of 3.'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    for (const code of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp']) {
      fireEvent.keyDown(document, { key: code, code });
    }
    expect(onMoveToIndex.mock.calls.map(([index]) => index)).toEqual([2, 1, 0]);
    expect(scrollToIndex.mock.calls.map(([index]) => index)).toEqual([2, 1, 0]);
    fireEvent.keyDown(document, { key: ' ', code: 'Space' });
    await waitFor(() => expect(onEnd).toHaveBeenCalled());
    expect(onEnd.mock.calls[0][0].active.id).toBe('b');
    await waitFor(() => expect(view.getByRole('status').textContent).toBe('Dropped B at position 1 of 3.'));
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(2));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    for (const code of ['ArrowDown', 'ArrowDown']) fireEvent.keyDown(document, { key: code, code });
    fireEvent.keyDown(document, { key: ' ', code: 'Space' });
    await waitFor(() => expect(onEnd).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(view.getByRole('status').textContent).toBe('Dropped B at position 3 of 3.'));
  });

});
