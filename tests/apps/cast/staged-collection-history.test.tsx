// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useStagedCollection } from '../../../apps/cast/renderer/hooks/use-staged-collection';

const initial = [{ id: 'one', name: 'Original' }];
const signatureOf = (item: (typeof initial)[number]) => JSON.stringify(item);
afterEach(cleanup);

describe('staged collection history', () => {
  it('coalesces consecutive writes with one held-key batch id', () => {
    const { result } = renderHook(() => useStagedCollection({
      persistedItems: initial, signatureOf, workbenchModeKey: 'stage-editor', currentWorkbenchMode: 'stage-editor',
    }));
    act(() => result.current.withHistoryBatch('held', () => result.current.setStagedItems([{ id: 'one', name: 'First' }])));
    act(() => result.current.withHistoryBatch('held', () => result.current.setStagedItems([{ id: 'one', name: 'Second' }])));
    act(() => result.current.undoDraft());
    expect(result.current.items).toEqual(initial);
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.redoDraft());
    expect(result.current.items[0].name).toBe('Second');
    act(() => result.current.withHistoryBatch('next', () => result.current.setStagedItems([{ id: 'one', name: 'Third' }])));
    act(() => result.current.undoDraft());
    expect(result.current.items[0].name).toBe('Second');
  });

  it('undoes an empty draft without falling through to project history and clears redo on a new edit', () => {
    const { result } = renderHook(() => useStagedCollection({
      persistedItems: initial, signatureOf, workbenchModeKey: 'theme-editor', currentWorkbenchMode: 'theme-editor',
    }));
    act(() => result.current.setStagedItems([]));
    expect(result.current).toMatchObject({ items: [], canUndo: true });
    act(() => result.current.undoDraft());
    expect(result.current.items).toEqual(initial);
    expect(result.current).toMatchObject({ canUndo: false, canRedo: true });
    act(() => result.current.redoDraft());
    expect(result.current.items).toEqual([]);
    act(() => result.current.undoDraft());
    act(() => result.current.setStagedItems([{ id: 'one', name: 'New' }]));
    expect(result.current).toMatchObject({ canRedo: false, canUndo: true });
    act(() => result.current.setStagedItems(null));
    expect(result.current).toMatchObject({ canUndo: false, canRedo: false });
  });
});
