// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import type { Slide } from '@lumacast/composition';
import { useMultiSelectionKeyHandler } from '@lumacast/selection';
import { SortableList } from '../../../apps/cast/renderer/components/layout/sortable-list/sortable-list';
import { useSortableOrder } from '../../../apps/cast/renderer/components/layout/sortable-list/use-sortable-order';
import { useSlideReorder, useSlideReorderTargets } from '../../../apps/cast/renderer/features/items/use-slide-reorder';
import { useSlideSelectionKeyboard } from '../../../apps/cast/renderer/hooks/use-slide-selection-keyboard';

const start = (id: string) => ({ active: { id } }) as DragStartEvent;
const end = (id: string, target: string) => ({ active: { id }, over: { id: target } }) as DragEndEvent;
const slides = (ids: string[]) => ids.map((id) => ({
  id,
  ...(id === 'S' || id === 'E' ? { runtimeBlank: id === 'S' ? 'start' : 'end' } : {}),
})) as Slide[];

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = Math.max(0, ['A', 'B', 'C', 'D', 'E'].indexOf(this.textContent ?? '')) * 90;
    return { x: 0, y: top, left: 0, top, right: 100, bottom: top + 80, width: 100, height: 80, toJSON: () => ({}) };
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['pointer', 'keyboard'] as const)('discards a %s drop when a row is inserted in the middle', (sensor) => {
  const commit = vi.fn();
  const { result, rerender } = renderHook(({ ids }) => useSortableOrder({ items: ids, getId: String, commit }), {
    initialProps: { ids: ['a', 'b', 'c'] },
  });
  const callbacks = result.current.dnd;
  act(() => callbacks.onDragStart(start('a')));
  rerender({ ids: ['a', 'x', 'b', 'c'] });
  act(() => {
    if (sensor === 'keyboard') callbacks.onKeyboardMoveToIndex(2);
    callbacks.onDragEnd(end('a', 'c'));
  });
  expect(commit).not.toHaveBeenCalled();
  expect(result.current.items).toEqual(['a', 'x', 'b', 'c']);
});

it('commits a keyboard move with a concurrently appended row using the latest commit callback', async () => {
  const oldCommit = vi.fn();
  const commit = vi.fn();
  const { result, rerender } = renderHook(({ ids, save }) => useSortableOrder({ items: ids, getId: String, commit: save }), {
    initialProps: { ids: ['a', 'b', 'c'], save: oldCommit },
  });
  const callbacks = result.current.dnd;
  act(() => callbacks.onDragStart(start('a')));
  rerender({ ids: ['a', 'b', 'c', 'x'], save: commit });
  await act(async () => { callbacks.onKeyboardMoveToIndex(3); callbacks.onDragEnd(end('a', 'x')); });
  expect(oldCommit).not.toHaveBeenCalled();
  expect(commit).toHaveBeenCalledWith(expect.objectContaining({
    previousIds: ['a', 'b', 'c', 'x'], orderedIds: ['b', 'c', 'x', 'a'], toIndex: 3,
  }));
});

it('discards a slide gesture when the source sequence changes and accepts a fresh one', async () => {
  const reorder = vi.fn(async () => {});
  const selected = new Set(['b', 'c']);
  const initial = slides(['S', 'a', 'b', 'c', 'd', 'E']);
  const { result, rerender } = renderHook(({ source }) => {
    const { items, dnd } = useSlideReorder(source, reorder, selected);
    return { items, dnd: useSlideReorderTargets(source, dnd) };
  }, { initialProps: { source: initial } });
  const sensor = result.current.dnd;
  act(() => sensor.onDragStart(start('c')));
  rerender({ source: slides(['S', 'a', 'b', 'c', 'E']) });
  expect(result.current.dnd.activeId).toBeNull();
  act(() => { sensor.onKeyboardMoveToIndex(4); sensor.onDragEnd(end('c', 'E')); });
  expect(result.current.items.map((slide) => slide.id)).toEqual(['S', 'a', 'b', 'c', 'E']);
  expect(reorder).not.toHaveBeenCalled();

  act(() => { result.current.dnd.onDragStart(start('c')); result.current.dnd.onKeyboardMoveToIndex(1); });
  expect(result.current.items.map((slide) => slide.id)).toEqual(['S', 'b', 'c', 'a', 'E']);
  await act(async () => result.current.dnd.onDragEnd(end('c', 'a')));
  expect(reorder).toHaveBeenCalled();
});

it('prevents keyboard block movement through a generated slide while skipping selected neighbours', () => {
  const reorder = vi.fn(async () => {});
  const source = slides(['S', 'a', 'b', 'E']);
  // A stale selection can include a generated row. It must still be a barrier.
  const { result } = renderHook(() => {
    const { items, dnd } = useSlideReorder(source, reorder, new Set(['a', 'b', 'E']));
    return { items, dnd: useSlideReorderTargets(source, dnd) };
  });
  act(() => { result.current.dnd.onDragStart(start('a')); result.current.dnd.onKeyboardMoveToIndex(2); });
  expect(result.current.items.map((slide) => slide.id)).toEqual(['S', 'a', 'b', 'E']);
  act(() => result.current.dnd.onDragEnd(end('a', 'E')));
  expect(reorder).not.toHaveBeenCalled();
});

it('uses current virtual keyboard bounds and callbacks after rows are removed and inserted', async () => {
  const calls: string[] = [];
  function List({ ids, version }: { ids: string[]; version: string }) {
    const [position, setPosition] = useState(1);
    const visibleIds = ids.filter((id) => id !== 'b');
    visibleIds.splice(Math.min(position, visibleIds.length), 0, 'b');
    return <SortableList.Root ids={visibleIds} layout="vertical"
      virtualizedKeyboard={{
        onMoveToIndex: (index) => { calls.push(version + ' move ' + index); setPosition(index); },
        scrollToIndex: (index) => { calls.push(version + ' scroll ' + index); },
      }}
      onDragStart={() => {}} onDragEnd={() => {}} onDragCancel={() => {}}>
      {visibleIds.map((id) => <SortableList.Item key={id} id={id}>{id.toUpperCase()}</SortableList.Item>)}
    </SortableList.Root>;
  }
  const view = render(<List ids={['a', 'b', 'c', 'd']} version="first" />);
  const handle = screen.getByRole('button', { name: 'B' });
  act(() => handle.focus());
  fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Picked up'));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  view.rerender(<List ids={['a', 'b', 'c']} version="removed" />);
  for (let i = 0; i < 2; i += 1) fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  expect(calls).toEqual(['removed move 2', 'removed scroll 2']);
  view.rerender(<List ids={['a', 'b', 'c', 'd', 'e']} version="added" />);
  for (let i = 0; i < 3; i += 1) fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  expect(calls.slice(2)).toEqual(['added move 3', 'added scroll 3', 'added move 4', 'added scroll 4']);
  fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Cancelled'));
});

it('announces a group drop without claiming an incorrect position', async () => {
  const commit = vi.fn();
  function List() {
    const { dnd } = useSlideReorder(slides(['a', 'b']), commit, new Set(['a', 'b']));
    return <SortableList.Root {...dnd} getItemLabel={(id) => id.toUpperCase()}>
      <SortableList.Item id="a">A</SortableList.Item><SortableList.Item id="b">B</SortableList.Item>
    </SortableList.Root>;
  }
  render(<List />);
  const handle = screen.getByRole('button', { name: 'A' });
  act(() => handle.focus());
  fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Picked up'));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  fireEvent.keyDown(document, { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Dropped A.'));
  expect(commit).not.toHaveBeenCalled();
});

it.each(['slides', 'collection'] as const)('lets Escape cancel a %s drag after its active row disappears', async (kind) => {
  const clear = vi.fn();
  const cancel = vi.fn();
  function List({ ids }: { ids: string[] }) {
    const selectionKeyDown = useMultiSelectionKeyHandler({ selectedCount: 1, selectAll: () => {}, clearSelection: clear });
    const slideKeyDown = useSlideSelectionKeyboard({
      selectAll: () => {}, clearSelection: clear, duplicateSelected: async () => {}, deleteSelected: async () => {},
    });
    return <SortableList.Root ids={ids} onDragStart={() => {}} onDragEnd={() => {}} onDragCancel={cancel}>
      <div onKeyDown={kind === 'slides' ? slideKeyDown : selectionKeyDown}>
        {ids.map((id) => <SortableList.Item key={id} id={id}>{id.toUpperCase()}</SortableList.Item>)}
      </div>
    </SortableList.Root>;
  }
  const view = render(<List ids={['a', 'b']} />);
  const handle = screen.getByRole('button', { name: 'A' });
  act(() => handle.focus());
  fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Picked up'));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  view.rerender(<List ids={['b']} />);
  const remaining = screen.getByRole('button', { name: 'B' });
  act(() => remaining.focus());
  fireEvent.keyDown(remaining, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(cancel).toHaveBeenCalled());
  expect(clear).not.toHaveBeenCalled();
  fireEvent.keyDown(remaining, { key: 'Escape', code: 'Escape' });
  expect(clear).toHaveBeenCalledOnce();
});

it('announces virtual keyboard movement when the destination has no mounted row', async () => {
  function List() {
    const [ids, setIds] = useState(['a', 'b', 'c']);
    return <SortableList.Root ids={ids} getItemLabel={(id) => id.toUpperCase()}
      virtualizedKeyboard={{
        onMoveToIndex: (index) => setIds((current) => {
          const next = current.filter((id) => id !== 'a');
          next.splice(index, 0, 'a');
          return next;
        }),
        scrollToIndex: () => {},
      }}
      onDragStart={() => {}} onDragEnd={() => {}} onDragCancel={() => {}}>
      <SortableList.Item id="a">A</SortableList.Item>
    </SortableList.Root>;
  }
  render(<List />);
  const handle = screen.getByRole('button', { name: 'A' });
  act(() => handle.focus());
  fireEvent.keyDown(handle, { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Picked up'));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  fireEvent.keyDown(document, { key: 'ArrowDown', code: 'ArrowDown' });
  await waitFor(() => expect(document.querySelector('[data-keyboard-drag-announcement]')?.textContent).toContain('position 2 of 3'));
  fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Cancelled'));
});
