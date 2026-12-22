// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTextElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { useDeckEditorValue } from '../../../apps/cast/renderer/contexts/asset-editor/use-deck-editor';

const api = vi.hoisted(() => ({
  deleteElementsBatch: vi.fn(), updateElement: vi.fn(), updateElementsBatch: vi.fn(), createElement: vi.fn(), createElementsBatch: vi.fn(),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: api }));
beforeEach(() => { vi.clearAllMocks(); });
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
    act(() => result.current.withHistoryBatch('held', () => result.current.replaceSlideElements('a', [{ ...a, x: 11 }], [a])));
    act(() => result.current.withHistoryBatch('held', () => result.current.replaceSlideElements('a', [{ ...a, x: 12 }], result.current.getSlideElements('a'))));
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
    act(() => result.current.replaceSlideElements('a', [{ ...a, x: 30 }], [a]));
    act(() => result.current.replaceSlideElements('b', [{ ...b, x: 40 }], [b]));
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.undoDraft());
    expect(result.current.getSlideElements('a')[0].x).toBe(30);
    expect(result.current.getSlideElements('b')[0].x).toBe(20);
    act(() => result.current.undoDraft());
    expect(result.current.getSlideElements('a')[0].x).toBe(10);
    act(() => result.current.redoDraft());
    expect(result.current.getSlideElements('a')[0].x).toBe(30);
  });

  it('saves only this operator\'s elements over what others did meanwhile', async () => {
    const element = (id: string, x = 10) => ({ ...createTextElement('a', { x }), id });
    const [mine, removed, theirs, gone] = ['mine', 'removed', 'theirs', 'gone'].map((id) => element(id));
    const { result, rerender } = renderHook(({ saved }) => useDeckEditorValue({
      workbenchMode: 'item-editor', slideElementsBySlideId: new Map([['a', saved]]),
      projectSlides: [], presentationsById: new Map(), lyricsById: new Map(), themeForItem: () => null,
      pushDeckChangesRef: { current: async () => {} },
      mutatePatch: async (action) => { await action(); return {} as never; }, setStatusText: () => {},
    }), { initialProps: { saved: [mine, removed, theirs, gone] } });
    act(() => result.current.replaceSlideElements('a', [{ ...mine, x: 50 }, theirs, gone, element('created')], [mine, removed, theirs, gone]));

    rerender({ saved: [mine, removed, { ...theirs, x: 99 }, element('added')] });
    expect(result.current.getSlideElements('a').map(({ id, x }) => [id, x])).toEqual([
      ['mine', 50], ['theirs', 99], ['created', 10], ['added', 10],
    ]);
    await act(async () => { await result.current.pushChanges(); });
    expect(api.deleteElementsBatch.mock.calls).toEqual([[['removed']]]);
    expect(api.updateElement.mock.calls).toEqual([[expect.objectContaining({ id: 'mine', x: 50 })]]);
    expect(api.createElement.mock.calls).toEqual([[expect.objectContaining({ id: 'created' })]]);
    expect(api.updateElementsBatch).not.toHaveBeenCalled();
    expect(api.createElementsBatch).not.toHaveBeenCalled();
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])('never deletes or reverts what an edit did not start from, draft open = %s, old callback = %s', async (open, old) => {
    const element = (id: string, x = 10) => ({ ...createTextElement('a', { x }), id });
    const [mine, theirs, added] = ['mine', 'theirs', 'added'].map((id) => element(id));
    const { result, rerender } = renderHook(({ saved }) => useDeckEditorValue({
      workbenchMode: 'item-editor', slideElementsBySlideId: new Map([['a', saved]]),
      projectSlides: [], presentationsById: new Map(), lyricsById: new Map(), themeForItem: () => null,
      pushDeckChangesRef: { current: async () => {} },
      mutatePatch: async (action) => { await action(); return {} as never; }, setStatusText: () => {},
    }), { initialProps: { saved: [mine, theirs] } });
    if (open) act(() => result.current.replaceSlideElements('a', [{ ...mine, y: 5 }, theirs], [mine, theirs]));
    // The canvas still holds the slide as it was before the other operator's change.
    const held = result.current.getSlideElements('a');
    const commit = result.current.replaceSlideElements;
    rerender({ saved: [mine, { ...theirs, x: 99 }, added] });
    act(() => (old ? commit : result.current.replaceSlideElements)('a', held.map((row) => (row.id === 'mine' ? { ...row, x: 50 } : row)), held));
    expect(result.current.getSlideElements('a').map(({ id, x }) => [id, x])).toEqual([['mine', 50], ['theirs', 99], ['added', 10]]);
    await act(async () => { await result.current.pushChanges(); });
    expect(api.deleteElementsBatch).not.toHaveBeenCalled();
    expect(api.updateElement.mock.calls).toEqual([[expect.objectContaining({ id: 'mine', x: 50 })]]);
  });

  it('keeps an added element when the operator steps back while a save is running', async () => {
    const element = (id: string, x = 10) => ({ ...createTextElement('a', { x }), id });
    const [mine, added] = [element('mine'), element('added')];
    let save!: () => void;
    const { result, rerender } = renderHook(({ saved }) => useDeckEditorValue({
      workbenchMode: 'item-editor', slideElementsBySlideId: new Map([['a', saved]]),
      projectSlides: [], presentationsById: new Map(), lyricsById: new Map(), themeForItem: () => null,
      pushDeckChangesRef: { current: async () => {} },
      mutatePatch: async (action) => { await action(); await new Promise<void>((resolve) => { save = resolve; }); return {} as never; },
      setStatusText: () => {},
    }), { initialProps: { saved: [mine] } });
    act(() => result.current.replaceSlideElements('a', [{ ...mine, x: 20 }], [mine]));
    act(() => result.current.replaceSlideElements('a', [{ ...mine, x: 30 }], result.current.getSlideElements('a')));
    rerender({ saved: [mine, added] });
    let pushed!: Promise<void>;
    await act(async () => { pushed = result.current.pushChanges(); });
    act(() => result.current.undoDraft());
    rerender({ saved: [{ ...mine, x: 30 }, added] });
    await act(async () => { save(); await pushed; });
    expect(result.current.getSlideElements('a').map(({ id, x }) => [id, x])).toEqual([['mine', 20], ['added', 10]]);
  });
});
