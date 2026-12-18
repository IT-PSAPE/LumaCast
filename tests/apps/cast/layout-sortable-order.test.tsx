// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core';
import { useSortableOrder } from '../../../apps/cast/renderer/components/layout/sortable-list/use-sortable-order';

const getId = (id: string) => id;
const start = (id: string) => ({ active: { id } }) as DragStartEvent;
const end = (id: string, over: string | null) => ({ active: { id }, over: over === null ? null : { id: over } }) as DragEndEvent;
const original = ['a', 'b', 'c', 'd', 'e'];

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('sortable order', () => {
  it('preserves falsy items while rendering an optimistic order', async () => {
    const save = deferred();
    const commit = vi.fn(() => save.promise);
    const { result } = renderHook(() => useSortableOrder({ items: [0, 1, 2], getId: String, commit }));
    act(() => result.current.dnd.onDragStart(start('0')));
    act(() => result.current.dnd.onDragEnd(end('0', '1')));
    expect(result.current.items).toEqual([1, 0, 2]);
    await act(async () => { save.resolve(); await save.promise; });
  });

  it('optimistically moves a selected block and hands off to the updated snapshot', async () => {
    const save = deferred();
    const commit = vi.fn(() => save.promise);
    const { result, rerender } = renderHook(({ items }) => useSortableOrder({
      items, getId, commit, selectedIds: new Set(['b', 'd']),
    }), { initialProps: { items: original } });
    act(() => result.current.dnd.onDragStart(start('b')));
    expect(result.current.dnd.activeId).toBe('b');
    act(() => result.current.dnd.onDragEnd(end('b', 'e')));
    expect(result.current.items).toEqual(['a', 'c', 'e', 'b', 'd']);
    expect(result.current.dnd.disabled).toBe(true);
    expect(commit).toHaveBeenCalledWith({
      id: 'b', fromIndex: 1, toIndex: 4, orderedIds: ['a', 'c', 'e', 'b', 'd'],
      movedIds: ['b', 'd'], previousIds: original,
    });
    act(() => { result.current.dnd.onDragStart(start('a')); result.current.dnd.onDragEnd(end('a', 'c')); });
    expect(commit).toHaveBeenCalledTimes(1);
    rerender({ items: ['a', 'c', 'e', 'b', 'd'] });
    await act(async () => { save.resolve(); await save.promise; });
    expect(result.current.items).toEqual(['a', 'c', 'e', 'b', 'd']);
    expect(result.current.isCommitting).toBe(false);
    expect(result.current.dnd.disabled).toBe(false);
  });

  it('reverts rejected and synchronously failed commits', async () => {
    const error = new Error('offline');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const save = deferred();
    const commit = vi.fn().mockReturnValueOnce(save.promise).mockImplementationOnce(() => { throw error; });
    const { result } = renderHook(() => useSortableOrder({ items: original, getId, commit }));
    act(() => { result.current.dnd.onDragStart(start('e')); result.current.dnd.onDragEnd(end('e', 'a')); });
    expect(result.current.items).toEqual(['e', 'a', 'b', 'c', 'd']);
    await act(async () => { save.reject(error); await save.promise.catch(() => {}); });
    expect(result.current.items).toEqual(original);
    expect(result.current.isCommitting).toBe(false);
    act(() => { result.current.dnd.onDragStart(start('a')); result.current.dnd.onDragEnd(end('a', 'c')); });
    expect(result.current.items).toEqual(original);
    expect(result.current.isCommitting).toBe(false);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('freezes order during a drag while accommodating new and deleted rows', async () => {
    const commit = vi.fn();
    const { result, rerender } = renderHook(({ items }) => useSortableOrder({ items, getId, commit }), { initialProps: { items: original } });
    act(() => result.current.dnd.onDragStart(start('b')));
    rerender({ items: ['a', 'b', 'd', 'e', 'f'] });
    expect(result.current.items).toEqual(['a', 'b', 'd', 'e', 'f']);
    await act(async () => result.current.dnd.onDragEnd(end('b', 'e')));
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({
      orderedIds: ['a', 'd', 'e', 'b', 'f'], previousIds: ['a', 'b', 'd', 'e', 'f'],
    }));
  });

  it.each([
    { items: ['b', 'a', 'c', 'd', 'e'], over: 'd' },
    { items: ['a', 'c', 'd', 'e'], over: 'd' },
    { items: ['a', 'b', 'd', 'e'], over: 'c' },
  ])('discards a drop invalidated by concurrent changes $items', ({ items, over }) => {
    const commit = vi.fn();
    const { result, rerender } = renderHook(({ items }) => useSortableOrder({ items, getId, commit }), { initialProps: { items: original } });
    act(() => result.current.dnd.onDragStart(start('b')));
    rerender({ items });
    act(() => result.current.dnd.onDragEnd(end('b', over)));
    expect(commit).not.toHaveBeenCalled();
    expect(result.current.items).toEqual(items);
    expect(result.current.dnd.activeId).toBeNull();
  });

  it('supports keyboard moves across selected rows and cancels without committing', async () => {
    const commit = vi.fn();
    const { result } = renderHook(() => useSortableOrder({ items: original, getId, commit, selectedIds: new Set(['b', 'c']) }));
    act(() => result.current.dnd.onKeyboardMoveToIndex(3));
    act(() => result.current.dnd.onDragStart(start('b')));
    act(() => { result.current.dnd.onKeyboardMoveToIndex(-1); result.current.dnd.onKeyboardMoveToIndex(2); });
    expect(result.current.items).toEqual(['a', 'd', 'b', 'c', 'e']);
    act(() => result.current.dnd.onDragCancel());
    expect(result.current.items).toEqual(original);
    expect(commit).not.toHaveBeenCalled();
    act(() => result.current.dnd.onDragStart(start('b')));
    act(() => result.current.dnd.onKeyboardMoveToIndex(4));
    await act(async () => result.current.dnd.onDragEnd(end('b', null)));
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({
      id: 'b', toIndex: 3, movedIds: ['b', 'c'], orderedIds: ['a', 'd', 'e', 'b', 'c'],
    }));
  });

  it('moves from the displayed position after a concurrent deletion during a keyboard drag', async () => {
    const commit = vi.fn();
    const { result, rerender } = renderHook(({ items }) => useSortableOrder({ items, getId, commit }), {
      initialProps: { items: ['a', 'b', 'c', 'd'] },
    });
    const sensorCallbacks = result.current.dnd;
    act(() => sensorCallbacks.onDragStart(start('b')));
    rerender({ items: ['b', 'c', 'd'] });
    expect(result.current.dnd.ids).toEqual(['b', 'c', 'd']);
    act(() => sensorCallbacks.onKeyboardMoveToIndex(1));
    expect(result.current.dnd.ids).toEqual(['c', 'b', 'd']);
    await act(async () => result.current.dnd.onDragEnd(end('b', null)));
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({
      id: 'b', fromIndex: 0, toIndex: 1, previousIds: ['b', 'c', 'd'], orderedIds: ['c', 'b', 'd'],
    }));
  });

  it('ignores missing, unchanged and selected targets and disables short lists', () => {
    const commit = vi.fn();
    const { result, rerender } = renderHook(({ items, disabled }) => useSortableOrder({
      items, getId, commit, disabled, selectedIds: new Set(['b', 'e']),
    }), { initialProps: { items: original, disabled: false } });
    for (const target of [null, 'b', 'missing', 'e']) {
      act(() => { result.current.dnd.onDragStart(start('b')); result.current.dnd.onDragEnd(end('b', target)); });
    }
    expect(commit).not.toHaveBeenCalled();
    rerender({ items: ['a'], disabled: false });
    expect(result.current.dnd.disabled).toBe(true);
    rerender({ items: original, disabled: true });
    expect(result.current.dnd.disabled).toBe(true);
  });
});
