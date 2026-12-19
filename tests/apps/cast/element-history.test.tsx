// @vitest-environment jsdom
import { StrictMode, useCallback, useMemo, useRef, useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import type { ActiveEditorSource } from '@lumacast/canvas';
import { applyElementUpdates } from '../../../apps/cast/renderer/contexts/canvas/canvas-helpers';
import { useElementOperations } from '../../../apps/cast/renderer/contexts/canvas/use-element-operations';
import { useElementHistory } from '../../../apps/cast/renderer/contexts/element/use-element-history';
import { useElementInspectorSync } from '../../../apps/cast/renderer/contexts/element/use-element-inspector-sync';

vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: {} }));

const text = {
  id: 'text', slideId: 'slide', type: 'text', x: 10, y: 20, width: 100, height: 50,
  rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
  payload: { text: 'Hello', fontFamily: 'Arial', fontSize: 20, color: '#ffffff', alignment: 'left' },
  createdAt: '2026-01-01', updatedAt: '2026-01-01',
} satisfies SlideElement;
const status = vi.fn();
const globalUndo = vi.fn(async () => {});
const globalRedo = vi.fn(async () => {});
const mutatePatch = async () => { throw new Error('Unexpected persistence call'); };

function useEditor() {
  const [elements, setElements] = useState<SlideElement[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Partial<SlideElement>>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const failWrite = useRef(false);
  const replaceElements = useCallback(async (next: SlideElement[]) => { setElements(next); }, []);
  const saveElementUpdates = useCallback(async (updates: ElementUpdateInput[]) => {
    if (failWrite.current) throw new Error('Write failed');
    setElements((current) => applyElementUpdates(current, updates));
  }, []);
  const selectElements = useCallback((ids: string[]) => setSelected(ids[0] ?? null), []);
  const effectiveElements = useMemo(
    () => elements.map((element) => ({ ...element, ...drafts[element.id] })),
    [elements, drafts],
  );
  const history = useElementHistory({
    baseElements: elements, effectiveElements, activeEditorEntityId: 'slide', hasActiveEditorSource: true,
    historyKey: 'slide', selectedElementIds: selected ? [selected] : [], mutatePatch,
    setStatusText: status, selectElements, setDraftElements: setDrafts, setCanvasInteracting: () => {},
    saveElementUpdates, replaceElements, globalUndo, globalRedo,
  });
  const inspector = useElementInspectorSync({
    selectedElementId: selected, sourceKey: 'slide', isMultiSelection: false, baseElements: elements,
    isCanvasInteracting: false, draftElements: drafts, setDraftElements: setDrafts,
    saveElementUpdate: useCallback((update) => history.commitElementUpdates([update]), [history.commitElementUpdates]),
  });
  const operations = useElementOperations({
    activeEditorSource: { editable: true, hasSource: true, elements } as ActiveEditorSource,
    isLyricsPresentation: false, baseElements: elements, effectiveElements,
    selection: { selectedElementIds: selected ? [selected] : [], primarySelectedElementId: selected, selectElements },
    history, setElementPayloadDraft: inspector.setElementPayloadDraft,
    setDraftElements: setDrafts, mutatePatch, setStatusText: status,
  });
  function create() {
    history.pushHistorySnapshot();
    setElements([text]);
    setSelected(text.id);
  }
  function createPair() {
    history.pushHistorySnapshot();
    setElements([text, { ...text, id: 'second', x: 70 }]);
    setSelected(text.id);
  }
  return { elements, history, inspector, operations, create, createPair, selectElements, failWrite };
}

function useSlideEditor(sameId = false) {
  const [slides, setSlides] = useState<Record<string, SlideElement[]>>({
    a: [text], b: [{ ...text, id: sameId ? 'text' : 'second', slideId: 'b' }],
  });
  const [slide, setSlide] = useState('a');
  const [selected, setSelected] = useState<string | null>('text');
  const [drafts, setDrafts] = useState<Record<string, Partial<SlideElement>>>({});
  const writes = useRef(vi.fn());
  const elements = slides[slide];
  const replaceElements = useCallback(async (next: SlideElement[]) => {
    setSlides((current) => ({ ...current, [slide]: next }));
  }, [slide]);
  const saveElementUpdates = useCallback(async (updates: ElementUpdateInput[]) => {
    writes.current(slide, updates);
    setSlides((current) => ({ ...current, [slide]: applyElementUpdates(current[slide], updates) }));
  }, [slide]);
  const selectElements = useCallback((ids: string[]) => setSelected(ids[0] ?? null), []);
  const history = useElementHistory({
    baseElements: elements, effectiveElements: elements, activeEditorEntityId: slide, hasActiveEditorSource: true,
    historyKey: slide, selectedElementIds: selected ? [selected] : [], mutatePatch,
    setStatusText: status, selectElements, setDraftElements: setDrafts, setCanvasInteracting: () => {},
    saveElementUpdates, replaceElements, globalUndo, globalRedo,
  });
  const inspector = useElementInspectorSync({
    selectedElementId: selected, sourceKey: slide, isMultiSelection: false, baseElements: elements,
    isCanvasInteracting: false, draftElements: drafts, setDraftElements: setDrafts,
    saveElementUpdate: useCallback((update) => history.commitElementUpdates([update]), [history.commitElementUpdates]),
  });
  function switchSlide() { setSlide('b'); setSelected(sameId ? 'text' : 'second'); }
  return { slides, drafts, history, inspector, switchSlide, writes };
}

beforeEach(() => { vi.useFakeTimers(); status.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('canvas element history', () => {
  it('passes a held nudge batch to the owning draft history', async () => {
    const batches: (string | undefined)[] = [];
    function withHistoryBatch<T>(batchId: string | undefined, action: () => T): T {
      batches.push(batchId);
      return action();
    }
    const { result } = renderHook(() => {
      const [elements, setElements] = useState<SlideElement[]>([text]);
      const history = useElementHistory({
        baseElements: elements, effectiveElements: elements, activeEditorEntityId: 'slide',
        hasActiveEditorSource: true, historyKey: 'slide', selectedElementIds: ['text'],
        mutatePatch, setStatusText: status, selectElements: () => {}, setDraftElements: () => {},
        setCanvasInteracting: () => {},
        saveElementUpdates: async (updates) => setElements((current) => applyElementUpdates(current, updates)),
        replaceElements: async (next) => setElements(next), globalUndo, globalRedo,
        draftHistory: { canUndo: false, canRedo: false, undoDraft: () => {}, redoDraft: () => {}, withHistoryBatch },
      });
      return { elements, history };
    });
    await act(async () => { await result.current.history.nudgeSelection(1, 0, 'held-arrow'); });
    expect(batches).toEqual(['held-arrow']);
    expect(result.current.elements[0].x).toBe(11);
  });

  it('undoes a debounced inspector edit before undoing creation, and redoes it', async () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.create());
    act(() => result.current.inspector.setElementDraft((draft) => draft && { ...draft, x: 30 }));
    act(() => result.current.inspector.setElementDraft((draft) => draft && { ...draft, x: 40 }));
    await act(async () => { vi.advanceTimersByTime(121); });
    expect(result.current.elements[0].x).toBe(40);
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements[0].x).toBe(10);
    await act(async () => { await result.current.history.redo(); });
    expect(result.current.elements[0].x).toBe(40);
    await act(async () => { await result.current.history.undo(); });
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements).toEqual([]);
  });

  it('records rename, visibility and lock once each and ignores no-ops', async () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.create());
    await act(async () => { await result.current.operations.renameElement('text', ' Label '); });
    await act(async () => { await result.current.operations.renameElement('text', 'Label'); });
    await act(async () => { await result.current.operations.toggleElementVisibility('text', false); });
    await act(async () => { await result.current.operations.toggleElementVisibility('text', false); });
    await act(async () => { await result.current.operations.toggleElementLock('text', true); });
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements[0].payload.locked).toBeFalsy();
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements[0].payload.visible).not.toBe(false);
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements[0].payload.name).toBeUndefined();
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements).toEqual([]);
  });

  it('does not add history or discard redo when a write fails', async () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.create());
    await act(async () => { await result.current.history.commitElementUpdates([{ id: 'text', x: 30 }]); });
    await act(async () => { await result.current.history.undo(); });
    result.current.failWrite.current = true;
    await act(async () => {
      await expect(result.current.history.commitElementUpdates([{ id: 'text', x: 50 }])).rejects.toThrow('Write failed');
    });
    result.current.failWrite.current = false;
    await act(async () => { await result.current.history.redo(); });
    expect(result.current.elements[0].x).toBe(30);
    await act(async () => { await result.current.history.undo(); });
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements).toEqual([]);
  });

  it('handles a failed autosave and records a later edit once', async () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.create());
    result.current.failWrite.current = true;
    act(() => result.current.inspector.setElementDraft((draft) => draft && { ...draft, x: 30 }));
    await act(async () => { vi.advanceTimersByTime(121); });
    expect(result.current.elements[0].x).toBe(10);
    result.current.failWrite.current = false;
    act(() => result.current.inspector.setElementDraft((draft) => draft && { ...draft, x: 40 }));
    await act(async () => { vi.advanceTimersByTime(121); });
    expect(result.current.elements[0].x).toBe(40);
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements[0].x).toBe(10);
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements).toEqual([]);
  });

  it('allows the same inspector change again after undo', async () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.create());
    act(() => result.current.inspector.setElementPayloadDraft((draft) => draft && { ...draft, color: '#ff0000' }));
    await act(async () => { vi.advanceTimersByTime(121); });
    await act(async () => { await result.current.history.undo(); });
    act(() => result.current.inspector.setElementPayloadDraft((draft) => draft && { ...draft, color: '#ff0000' }));
    await act(async () => { vi.advanceTimersByTime(121); });
    expect(result.current.elements[0].payload).toMatchObject({ color: '#ff0000' });
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements[0].payload).toMatchObject({ color: '#ffffff' });
  });

  it('flushes each pending edit on rapid selection switches and undoes it once', async () => {
    const { result } = renderHook(useEditor, { wrapper: StrictMode });
    act(() => result.current.createPair());
    act(() => result.current.inspector.setElementDraft((draft) => draft && { ...draft, x: 30 }));
    await act(async () => { result.current.selectElements(['second']); });
    expect(result.current.elements[0].x).toBe(30);
    act(() => result.current.inspector.setElementDraft((draft) => draft && { ...draft, x: 90 }));
    await act(async () => { result.current.selectElements(['text']); });
    expect(result.current.elements[1].x).toBe(90);
    await act(async () => { vi.advanceTimersByTime(500); });
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements[1].x).toBe(70);
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements[0].x).toBe(10);
  });

  it('flushes to the original slide on a source switch without duplicate saves', async () => {
    const { result } = renderHook(useSlideEditor, { wrapper: StrictMode });
    act(() => result.current.inspector.setElementDraft((draft) => draft && { ...draft, x: 42 }));
    await act(async () => { result.current.switchSlide(); });
    expect(result.current.slides.a[0].x).toBe(42);
    expect(result.current.slides.b[0].x).toBe(10);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(result.current.writes.current).toHaveBeenCalledTimes(1);
    expect(result.current.writes.current.mock.calls[0][0]).toBe('a');
    expect(result.current.drafts).toEqual({});
  });

  it('keeps drafts scoped to their source even if element IDs match', async () => {
    const { result } = renderHook(() => useSlideEditor(true), { wrapper: StrictMode });
    act(() => result.current.inspector.setElementDraft((draft) => draft && { ...draft, x: 42 }));
    await act(async () => { result.current.switchSlide(); });
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(result.current.slides.a[0].x).toBe(42);
    expect(result.current.slides.b[0].x).toBe(10);
    expect(result.current.inspector.elementDraft?.x).toBe(10);
    expect(result.current.drafts).toEqual({});
    expect(result.current.writes.current).toHaveBeenCalledTimes(1);
  });
});
