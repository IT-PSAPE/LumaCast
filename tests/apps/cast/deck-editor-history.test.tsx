// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTextElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { useDeckEditorValue } from '../../../apps/cast/renderer/contexts/asset-editor/use-deck-editor';

vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: {} }));
afterEach(cleanup);

describe('deck draft history', () => {
  it('coalesces repeated slide replacements for a held key', () => {
    const a = { ...createTextElement('a', { x: 10 }), id: 'a-text' };
    const { result } = renderHook(() => useDeckEditorValue({
      workbenchMode: 'item-editor', slideElementsBySlideId: new Map([['a', [a]]]),
      projectSlides: [], presentationsById: new Map(), lyricsById: new Map(), themeForItem: () => null,
      pushDeckChangesRef: { current: async () => {} },
      mutatePatch: async () => { throw new Error('Unexpected save'); }, setStatusText: () => {},
    }));
    act(() => result.current.withHistoryBatch('held', () => result.current.replaceSlideElements('a', [{ ...a, x: 11 }])));
    act(() => result.current.withHistoryBatch('held', () => result.current.replaceSlideElements('a', [{ ...a, x: 12 }])));
    act(() => result.current.undoDraft());
    expect(result.current.getSlideElements('a')[0].x).toBe(10);
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.redoDraft());
    expect(result.current.getSlideElements('a')[0].x).toBe(12);
  });

  it('undoes staged edits across slide switches in order', () => {
    const a = { ...createTextElement('a', { x: 10 }), id: 'a-text' };
    const b = { ...createTextElement('b', { x: 20 }), id: 'b-text' };
    const { result } = renderHook(() => useDeckEditorValue({
      workbenchMode: 'item-editor',
      slideElementsBySlideId: new Map([['a', [a]], ['b', [b]]]),
      projectSlides: [], presentationsById: new Map(), lyricsById: new Map(),
      themeForItem: () => null,
      pushDeckChangesRef: { current: async () => {} },
      mutatePatch: async () => { throw new Error('Unexpected save'); },
      setStatusText: () => {},
    }));
    act(() => result.current.replaceSlideElements('a', [{ ...a, x: 30 }]));
    act(() => result.current.replaceSlideElements('b', [{ ...b, x: 40 }]));
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.undoDraft());
    expect(result.current.getSlideElements('a')[0].x).toBe(30);
    expect(result.current.getSlideElements('b')[0].x).toBe(20);
    act(() => result.current.undoDraft());
    expect(result.current.getSlideElements('a')[0].x).toBe(10);
    act(() => result.current.redoDraft());
    expect(result.current.getSlideElements('a')[0].x).toBe(30);
  });
});
