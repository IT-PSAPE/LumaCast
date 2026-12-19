// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import { SortableList, useSortableOrder } from '../../../apps/cast/renderer/components/layout/sortable-list';

const ids = ['opaque-1', 'opaque-2'];
const getId = (id: string) => id;
const start = (id: string) => ({ active: { id } }) as DragStartEvent;
const end = (id: string, over: string) => ({ active: { id }, over: { id: over } }) as DragEndEvent;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

it('announces a generic item name when the list has no labels', async () => {
  const commit = vi.fn();
  function List() {
    const { dnd } = useSortableOrder({ items: ids, getId, commit });
    return <SortableList.Root {...dnd}>
      <SortableList.Item id={ids[0]}>First</SortableList.Item>
      <SortableList.Item id={ids[1]}>Second</SortableList.Item>
    </SortableList.Root>;
  }
  render(<List />);
  fireEvent.keyDown(screen.getByRole('button', { name: 'First' }), { key: ' ', code: 'Space' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Picked up item. Current position 1 of 2.'));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Cancelled dragging item.'));
  expect(commit).not.toHaveBeenCalled();
}, 20000);

it('rejects starts while disabled and discards a drag disabled before the drop', () => {
  const commit = vi.fn();
  const { result, rerender } = renderHook(({ disabled }) => useSortableOrder({ items: ids, getId, commit, disabled }), {
    initialProps: { disabled: true },
  });
  act(() => result.current.dnd.onDragStart(start(ids[0])));
  expect(result.current.dnd.activeId).toBeNull();
  act(() => result.current.dnd.onDragEnd(end(ids[0], ids[1])));
  expect(commit).not.toHaveBeenCalled();
  rerender({ disabled: false });
  act(() => result.current.dnd.onDragStart(start(ids[0])));
  expect(result.current.dnd.activeId).toBe(ids[0]);
  rerender({ disabled: true });
  act(() => result.current.dnd.onDragEnd(end(ids[0], ids[1])));
  expect(result.current.dnd.activeId).toBeNull();
  expect(result.current.items).toEqual(ids);
  expect(commit).not.toHaveBeenCalled();
});

it('lifts and drops with plain Space only, ignoring held and modified keys', async () => {
  const commit = vi.fn();
  function List() {
    const { dnd } = useSortableOrder({ items: ids, getId, commit });
    return <SortableList.Root {...dnd}><SortableList.Item id={ids[0]}>First</SortableList.Item>
      <SortableList.Item id={ids[1]}>Second</SortableList.Item></SortableList.Root>;
  }
  render(<List />);
  const first = screen.getByRole('button', { name: 'First' });
  fireEvent.keyDown(first, { key: 'Enter', code: 'Enter' });
  fireEvent.keyDown(first, { key: ' ', code: 'Space', ctrlKey: true });
  fireEvent.keyDown(first, { key: ' ', code: 'Space', repeat: true });
  expect(document.querySelector('[data-sortable-dragging]')).toBeNull();
  fireEvent.keyDown(first, { key: ' ', code: 'Space' });
  await waitFor(() => expect(document.querySelector('[data-sortable-dragging]')).not.toBeNull());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  for (const key of [
    { key: 'Enter', code: 'Enter' },
    { key: ' ', code: 'Space', repeat: true },
    { key: ' ', code: 'Space', shiftKey: true },
  ]) fireEvent.keyDown(document, key);
  expect(document.querySelector('[data-sortable-dragging]')).not.toBeNull();
  fireEvent.keyDown(document, { key: ' ', code: 'Space' });
  await waitFor(() => expect(document.querySelector('[data-sortable-dragging]')).toBeNull());
});
