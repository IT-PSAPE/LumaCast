// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Slide } from '@lumacast/composition';
import { useSlideReorder, useSlideReorderTargets } from '../../../apps/cast/renderer/features/items/use-slide-reorder';

const slides = [
  { id: 'start', runtimeBlank: 'start' }, { id: 'a' }, { id: 'b' }, { id: 'end', runtimeBlank: 'end' },
] as Slide[];

function setup(selected: string[]) {
  const stored = ['a', 'b'];
  const reorder = vi.fn(async (id: string, visibleIndex: number) => {
    const index = visibleIndex - 1;
    if (index < 0 || index >= stored.length) return;
    const previous = stored.indexOf(id);
    if (previous < 0) return;
    stored.splice(previous, 1);
    stored.splice(index, 0, id);
  });
  const focus = vi.fn();
  const selectedIds = new Set(selected);
  const hook = renderHook(() => {
    const { dnd, items } = useSlideReorder(slides, reorder, selectedIds, 'a', focus);
    return { dnd: useSlideReorderTargets(slides, dnd), items };
  });
  const start = (id: string) => act(() => hook.result.current.dnd.onDragStart(
    { active: { id } } as Parameters<typeof hook.result.current.dnd.onDragStart>[0],
  ));
  const drop = async (id: string, target: string) => {
    await act(async () => hook.result.current.dnd.onDragEnd(
      { active: { id }, over: { id: target } } as Parameters<typeof hook.result.current.dnd.onDragEnd>[0],
    ));
  };
  return { ...hook, stored, reorder, focus, start, drop };
}

afterEach(cleanup);

it('keeps a selected group ahead of the generated ending blank', async () => {
  const { start, drop, stored, reorder } = setup(['a', 'b']);
  start('a');
  await drop('a', 'end');
  expect(stored).toEqual(['a', 'b']);
  expect(reorder).not.toHaveBeenCalled();
});

it('moves an authored slide to either edge without moving generated blanks', async () => {
  const { start, drop, stored, reorder, focus } = setup(['b']);
  start('b');
  await drop('b', 'start');
  await waitFor(() => expect(reorder).toHaveBeenCalledWith('b', 1));
  expect(stored).toEqual(['b', 'a']);
  expect(focus).toHaveBeenCalledWith(2);
});

it('blocks dragging generated slides and prevents keyboard moves onto blanks', async () => {
  const { result, start, drop, stored, reorder } = setup(['a']);
  start('start');
  expect(result.current.dnd.activeId).toBeNull();
  await drop('start', 'b');
  expect(reorder).not.toHaveBeenCalled();
  start('a');
  act(() => result.current.dnd.onKeyboardMoveToIndex(3));
  expect(result.current.items.map(slide => slide.id)).toEqual(['start', 'a', 'b', 'end']);
  act(() => result.current.dnd.onKeyboardMoveToIndex(2));
  expect(result.current.items.map(slide => slide.id)).toEqual(['start', 'b', 'a', 'end']);
  await drop('a', 'end');
  await waitFor(() => expect(reorder).toHaveBeenCalledWith('a', 2));
  expect(stored).toEqual(['b', 'a']);
});
