// @vitest-environment jsdom
import { useCallback, useMemo, useRef, useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActiveEditorSource } from '@lumacast/canvas';
import { type Slide, type SlideElement } from '@lumacast/composition';
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import { createTextElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { useElementDrafts } from '../../../apps/cast/renderer/contexts/canvas/use-element-drafts';
import { useDeckEditorValue } from '../../../apps/cast/renderer/contexts/asset-editor/use-deck-editor';
import { applyElementUpdates } from '../../../apps/cast/renderer/contexts/canvas/canvas-helpers';

const fixture = vi.hoisted(() => ({
  replaceSlideElements: vi.fn(),
  api: {
    deleteElementsBatch: vi.fn((ids: string[]) => ({ kind: 'delete', ids })),
    updateElement: vi.fn((update: unknown) => ({ kind: 'update', updates: [update] })),
    updateElementsBatch: vi.fn((updates: unknown[]) => ({ kind: 'update', updates })),
    createElement: vi.fn((element: unknown) => ({ kind: 'create', elements: [element] })),
    createElementsBatch: vi.fn((elements: unknown[]) => ({ kind: 'create', elements })),
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useDeckEditor: () => ({ replaceSlideElements: fixture.replaceSlideElements }),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: fixture.api }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function itemSource(id: string, elements: SlideElement[]) {
  return { mode: 'item-editor', meta: { slideId: id }, elements } as ActiveEditorSource;
}

describe('canvas drafts across slides', () => {
  it('commits the outgoing slide, removes its drafts and retains later edits', () => {
    const a = createTextElement('a');
    const b = createTextElement('b');
    const { result, rerender } = renderHook(({ source }) => useElementDrafts(source), {
      initialProps: { source: itemSource('a', [a]) },
    });
    act(() => {
      result.current.setDraftElements({ [a.id]: { x: 50 } });
      result.current.setCanvasInteracting(true);
    });
    expect(result.current.effectiveElements[0].x).toBe(50);
    rerender({ source: itemSource('b', [b]) });
    expect(fixture.replaceSlideElements).toHaveBeenCalledWith('a', [expect.objectContaining({ id: a.id, x: 50 })], [a]);
    expect(result.current.draftElements).toEqual({});
    act(() => result.current.setDraftElements((current) => ({ ...current, [b.id]: { y: 30 } })));
    rerender({ source: { mode: 'show', elements: [] } as unknown as ActiveEditorSource });
    expect(fixture.replaceSlideElements).toHaveBeenLastCalledWith('b', [expect.objectContaining({ id: b.id, y: 30 })], [b]);
    expect(result.current.isDeckEdit).toBe(false);
    expect(result.current.draftElements).toEqual({});
    act(() => result.current.setCanvasInteracting(false));
    expect(result.current.isCanvasInteracting).toBe(false);
  });

  it('handles an empty deck selection and non-deck drafts', () => {
    const a = createTextElement('overlay');
    const { result, rerender } = renderHook(({ source }) => useElementDrafts(source), {
      initialProps: { source: { mode: 'overlay-editor', elements: [a] } as unknown as ActiveEditorSource },
    });
    act(() => result.current.setDraftElements({ [a.id]: { x: 7 } }));
    expect(result.current.effectiveElements[0].x).toBe(7);
    rerender({ source: itemSource('', []) });
    expect(result.current.currentDeckSlideId).toBe('');
    expect(fixture.replaceSlideElements).not.toHaveBeenCalled();
  });
});

const slide = (id: string): Slide => ({
  id, presentationId: 'p', lyricId: null, presentationThemeId: null, lyricThemeId: null,
  overlayThemeId: null, overlayId: null, stageId: null, kind: 'presentation',
  width: 1920, height: 1080, notes: '', order: 0, backgroundSource: 'local', createdAt: '', updatedAt: '',
});

function useDeckHarness(initial: Record<string, SlideElement[]>, linked = false) {
  const [stored, setStored] = useState(initial);
  const [mode, setMode] = useState<'item-editor' | 'show'>('item-editor');
  const [fail, setFail] = useState(false);
  const theme = useMemo(() => ({ id: 'theme', slideId: 'theme-slide', name: 'Theme', width: 1920, height: 1080, order: 0, elements: [createTextElement('theme-slide')], createdAt: '', updatedAt: '' }), []);
  const slides = useMemo(() => Object.keys(initial).map(slide), [initial]);
  const map = useMemo(() => new Map(Object.entries(stored)), [stored]);
  const presentations = useMemo(() => new Map([['p', { id: 'p', title: 'P', themeId: linked ? 'theme' : null, order: 0, createdAt: '', updatedAt: '' }]]), [linked]);
  const pushRef = useRef<() => Promise<void>>(async () => {});
  const mutate = useCallback(async (action: () => Promise<SnapshotPatch>) => {
    if (fail) throw new Error('Write failed');
    const op = await action() as unknown as { kind: string; ids?: string[]; updates?: Array<{ id: string; x?: number }>; elements?: SlideElement[] };
    setStored((old) => Object.fromEntries(Object.entries(old).map(([id, elements]) => {
      if (op.kind === 'delete') return [id, elements.filter((el) => !op.ids!.includes(el.id))];
      if (op.kind === 'update') return [id, applyElementUpdates(elements, op.updates!)];
      return [id, [...elements, ...(op.elements ?? []).filter((el) => el.slideId === id)]];
    })));
    return {} as AppSnapshot;
  }, [fail]);
  const deck = useDeckEditorValue({
    workbenchMode: mode, slideElementsBySlideId: map, projectSlides: slides,
    presentationsById: presentations, lyricsById: new Map(), themeForItem: () => linked ? theme : null,
    pushDeckChangesRef: pushRef, mutatePatch: mutate as never, setStatusText: () => {},
  });
  return { deck, stored, setStored, setMode, setFail, pushRef, theme };
}

describe('deck staging', () => {
  it('pushes deletes, updates and creates and preserves drafts on a failed write', async () => {
    const a = createTextElement('a');
    const b = createTextElement('a');
    const c = createTextElement('a');
    const { result } = renderHook(() => useDeckHarness({ a: [a, b] }));
    act(() => result.current.deck.replaceSlideElements('a', [{ ...a, x: 99 }, c], [a, b]));
    expect(result.current.deck.hasPendingChanges).toBe(true);
    act(() => result.current.setFail(true));
    await act(async () => { await expect(result.current.deck.pushChanges()).rejects.toThrow('Write failed'); });
    expect(result.current.deck.hasPendingChanges).toBe(true);
    act(() => result.current.setFail(false));
    await act(async () => { await result.current.pushRef.current(); });
    expect(result.current.stored.a.map((el) => [el.id, el.x])).toEqual([[a.id, 99], [c.id, c.x]]);
    expect(result.current.deck.hasPendingChanges).toBe(false);
    expect(fixture.api.deleteElementsBatch).toHaveBeenCalledWith([b.id]);
    expect(fixture.api.updateElement).toHaveBeenCalled();
    expect(fixture.api.createElement).toHaveBeenCalled();
  });

  it('resolves linked theme elements and stages explicit edits', () => {
    const { result } = renderHook(() => useDeckHarness({ a: [] }, true));
    const resolved = result.current.deck.getSlideElements('a');
    expect(resolved[0].sourceThemeElementId).toBe(result.current.theme.elements[0].id);
    expect(result.current.deck.getSlideElements('a')).toBe(resolved);
    const next = [{ ...resolved[0], x: 123 }];
    act(() => result.current.deck.replaceSlideElements('a', next, resolved));
    expect(result.current.deck.getSlideElements('a')[0].x).toBe(123);
    expect(result.current.deck.hasPendingChanges).toBe(true);
  });

  it('keeps both operators\' changes to an element linked to a theme', async () => {
    const { result } = renderHook(() => useDeckHarness({ a: [] }, true));
    const shown = result.current.deck.getSlideElements('a');
    const theirs = { ...shown[0], x: 300, themeOverrideKeys: ['x'] };
    act(() => result.current.deck.replaceSlideElements('a', [{ ...shown[0], y: 123 }], shown));
    act(() => result.current.setStored({ a: [theirs] }));
    expect(result.current.deck.getSlideElements('a')[0]).toMatchObject({ x: 300, y: 123, themeOverrideKeys: ['x', 'y'] });
    await act(async () => { await result.current.deck.pushChanges(); });
    expect(fixture.api.createElement).not.toHaveBeenCalled();
    expect(fixture.api.updateElement).toHaveBeenCalledWith({ id: shown[0].id, y: 123, themeOverrideKeys: ['x', 'y'] });
  });

  it('auto-pushes staged slides when leaving the editor', async () => {
    const a = createTextElement('a');
    const { result } = renderHook(() => useDeckHarness({ a: [a] }));
    act(() => result.current.deck.replaceSlideElements('a', [{ ...a, x: 71 }], [a]));
    await act(async () => { result.current.setMode('show'); });
    await vi.waitFor(() => expect(result.current.stored.a[0].x).toBe(71));
    expect(result.current.deck.hasPendingChanges).toBe(false);
  });
});
