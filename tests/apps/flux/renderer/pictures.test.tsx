// @vitest-environment jsdom
// What stands in while a picture is made, in the grid and on the stage.
import type {} from '../../../../apps/flux/renderer/env';
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DesktopAPI, ViewFrame, ViewRequest } from '../../../../apps/flux/shared/desktop-api';
import { Thumb } from '../../../../apps/flux/renderer/photos/Thumb';
import { prepare, stopPreparing, useFrame } from '../../../../apps/flux/renderer/stage/frames';
import { photo } from './library';

let draw: ReturnType<typeof vi.fn<DesktopAPI['render']>>;
beforeEach(() => {
  draw = vi.fn<DesktopAPI['render']>();
  window.lumaflux = {
    thumbnailUrl: (id: string, revision: number) => `new:${id}/${revision}`,
    lastThumbnailUrl: (id: string, revision: number) => `last:${id}/${revision}`,
    render: draw,
  } as unknown as DesktopAPI;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const images = (box: HTMLElement) => [...box.querySelectorAll('img')].map((image) => `${image.getAttribute('src')}${image.className.includes('hidden') ? ' hidden' : ''}`);

it('shows the picture from before an edit until the new one is there', () => {
  const first = render(<Thumb photo={photo('a')} />);
  fireEvent.load(first.container.querySelector('img')!);
  first.unmount();
  // Back in the grid after an edit.
  const { container } = render(<Thumb photo={photo('a', { revision: 1 })} />);
  expect(images(container)).toEqual(['new:a/0', 'new:a/1 hidden']);
  fireEvent.load(container.querySelectorAll('img')[1]!);
  expect(images(container)).toEqual(['new:a/1']);
  // One that is gone after all makes room for one on disk.
  vi.useFakeTimers();
  const later = render(<Thumb photo={photo('a', { revision: 3 })} />).container;
  act(() => vi.advanceTimersByTime(100));
  expect(images(later)).toEqual(['new:a/1', 'new:a/3 hidden']);
  fireEvent.error(later.querySelector('img')!);
  expect(images(later)).toEqual(['last:a/3', 'new:a/3 hidden']);
  // Where another crop would not fit, nothing stands in.
  expect(images(render(<Thumb exact photo={photo('a', { revision: 2 })} />).container)).toEqual(['new:a/2']);
});

it('asks for an earlier picture when the new one takes a while, and tries again after a failure', () => {
  vi.useFakeTimers();
  const { container } = render(<Thumb photo={photo('b')} />);
  expect(images(container)).toEqual(['new:b/0']);
  act(() => vi.advanceTimersByTime(100));
  expect(images(container)).toEqual(['last:b/0', 'new:b/0 hidden']);
  // There is none.
  fireEvent.error(container.querySelector('img')!);
  expect(images(container)).toEqual(['new:b/0']);
  fireEvent.error(container.querySelector('img')!);
  expect(images(container)).toEqual([]);
  act(() => vi.advanceTimersByTime(1000));
  expect(images(container)).toEqual(['new:b/0']);
  // Failed twice: the place says so, and it goes on trying.
  fireEvent.error(container.querySelector('img')!);
  expect(container.querySelector('svg')).not.toBeNull();
  act(() => vi.advanceTimersByTime(2000));
  fireEvent.load(container.querySelector('img')!);
  expect(container.querySelector('svg')).toBeNull();
  expect(images(container)).toEqual(['new:b/0']);
});

const frame = (width: number): ViewFrame => ({ width, height: 1, data: new Uint8ClampedArray(width * 4) });
const request = (id: string, change: Partial<ViewRequest> = {}): ViewRequest => ({ id, recipe: photo(id).recipe, maxEdge: 10, lane: 'stage', ...change });

it('shows a photo in another size at once, but not another edit or part of it', async () => {
  draw.mockImplementation(async ({ maxEdge }) => frame(maxEdge!));
  const library = renderHook(() => useFrame(request('c')));
  expect(library.result.current).toMatchObject({ shown: null, settled: false });
  await waitFor(() => expect(library.result.current.settled).toBe(true));
  library.unmount();
  // Edit has another room for it.
  const edit = renderHook(() => useFrame(request('c', { maxEdge: 20 })));
  expect(edit.result.current).toMatchObject({ settled: false, shown: { frame: { width: 10 } } });
  await waitFor(() => expect(edit.result.current).toMatchObject({ settled: true, shown: { frame: { width: 20 } } }));
  draw.mockImplementation(() => new Promise(() => {}));
  for (const other of [{ recipe: { ...photo('c').recipe, exposure: 1 } }, { uncropped: true }, { region: { x: 0, y: 0, width: 1, height: 1 } }, { maskId: 'm' }])
    expect(renderHook(() => useFrame(request('c', other))).result.current.shown).toBeNull();
});

it('makes no more pictures ahead once nobody waits for them', async () => {
  let done = (_frame: ViewFrame) => {};
  draw.mockImplementation(() => new Promise((resolve) => (done = resolve)));
  const work = prepare([request('d'), request('e')]);
  stopPreparing();
  done(frame(10));
  await work;
  expect(draw.mock.calls.map(([{ id, lane }]) => [id, lane])).toEqual([['d', 'ahead']]);
});
