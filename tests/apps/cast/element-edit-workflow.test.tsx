// @vitest-environment jsdom
import { useCallback, useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActiveEditorSource } from '@lumacast/canvas';
import type { SlideElement } from '@lumacast/composition';
import type { ElementCreateInput, ElementUpdateInput } from '@lumacast/protocol';
import { createTextElement, newSlideShapeElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { useElementHistory } from '../../../apps/cast/renderer/contexts/element/use-element-history';
import { useElementOperations } from '../../../apps/cast/renderer/contexts/canvas/use-element-operations';
import { applyElementUpdates } from '../../../apps/cast/renderer/contexts/canvas/canvas-helpers';

const api = vi.hoisted(() => ({
  deleteElement: vi.fn((id: string) => ({ kind: 'delete', ids: [id] })),
  deleteElementsBatch: vi.fn((ids: string[]) => ({ kind: 'delete', ids })),
  createElementsBatch: vi.fn((elements: unknown[]) => ({ kind: 'create', elements })),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: api }));
afterEach(cleanup);
function useEditor() {
  const [elements, setElements] = useState<SlideElement[]>(() => [
    { ...createTextElement('slide', { text: 'One', x: 10, y: 10, width: 20, height: 20 }), id: 'a' },
    { ...createTextElement('slide', { text: 'Two', x: 45, y: 30, width: 20, height: 20 }), id: 'b' },
    { ...newSlideShapeElement('slide'), id: 'c', x: 110, y: 70, width: 20, height: 20 },
  ]);
  const [selected, selectElements] = useState(['a', 'b', 'c']);
  const [, setDrafts] = useState<Record<string, Partial<SlideElement>>>({});
  const [, setPayload] = useState<SlideElement['payload'] | null>(null);
  const status = useCallback(() => {}, []);
  const saveElementUpdates = useCallback(async (updates: ElementUpdateInput[]) => {
    setElements((previous) => applyElementUpdates(previous, updates));
  }, []);
  const history = useElementHistory({
    baseElements: elements, effectiveElements: elements, activeEditorEntityId: 'slide', hasActiveEditorSource: true,
    historyKey: 'slide', selectedElementIds: selected, mutatePatch: async () => { throw Error('Unexpected persistence'); },
    setStatusText: status, selectElements, setDraftElements: setDrafts, setCanvasInteracting: () => {},
    saveElementUpdates, replaceElements: async (next) => setElements(next),
    globalUndo: async () => {}, globalRedo: async () => {},
  });
  const source = { mode: 'item-editor', editable: true, hasSource: true, elements, replaceElements: setElements,
    frame: { width: 200, height: 100 } } as unknown as ActiveEditorSource;
  const operations = useElementOperations({
    activeEditorSource: source, isLyricsPresentation: false, baseElements: elements, effectiveElements: elements,
    selection: { selectedElementIds: selected, primarySelectedElementId: selected[0] ?? null, selectElements },
    history, setElementPayloadDraft: setPayload, setDraftElements: setDrafts,
    mutatePatch: async () => { throw Error('Unexpected persistence'); }, setStatusText: status,
  });
  return { elements, selected, selectElements, history, operations };
}

function usePersistedEditor() {
  const [elements, setElements] = useState<SlideElement[]>(() => [
    { ...createTextElement('slide', { text: 'A' }), id: 'a' },
    { ...newSlideShapeElement('slide'), id: 'b' },
  ]);
  const [selected, selectElements] = useState(['a', 'b']);
  const mutatePatch = useCallback(async (action: () => Promise<unknown>) => {
    const op = await action() as unknown as { kind: string; ids?: string[]; elements?: ElementCreateInput[] };
    setElements((previous) => op.kind === 'delete'
      ? previous.filter((element) => !op.ids!.includes(element.id))
      : [...previous, ...op.elements!.map((input) => ({
        ...input, id: input.id!, rotation: input.rotation ?? 0, opacity: input.opacity ?? 1,
        zIndex: input.zIndex ?? 0, layer: input.layer ?? 'content', createdAt: '', updatedAt: '',
      }))]);
    return {} as never;
  }, []);
  const history = {
    pushHistorySnapshot: () => {}, commitElementUpdates: async () => {},
  } as unknown as ReturnType<typeof useElementHistory>;
  const operations = useElementOperations({
    activeEditorSource: { mode: 'item-editor', editable: false, hasSource: false, elements } as ActiveEditorSource,
    isLyricsPresentation: false, baseElements: elements, effectiveElements: elements,
    selection: { selectedElementIds: selected, primarySelectedElementId: selected[0] ?? null, selectElements },
    history, setElementPayloadDraft: () => {}, setDraftElements: () => {}, mutatePatch, setStatusText: () => {},
  });
  return { elements, selected, selectElements, operations };
}

describe('element editing commands', () => {
  it('aligns and distributes the unlocked selection, with undo', async () => {
    const { result } = renderHook(useEditor);
    await act(async () => { await result.current.operations.distributeSelection('horizontal'); });
    expect(result.current.elements.map((e) => e.x)).toEqual([10, 60, 110]);
    await act(async () => { await result.current.operations.alignSelection('top', 'selection'); });
    expect(result.current.elements.map((e) => e.y)).toEqual([10, 10, 10]);
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements.map((e) => e.y)).toEqual([10, 30, 70]);
    await act(async () => { await result.current.operations.alignSelection('right', 'slide', ['c']); });
    expect(result.current.elements[2].x).toBe(180);
    await act(async () => {
      await result.current.operations.alignSelection('left', 'selection', ['a']);
      await result.current.operations.distributeSelection('vertical', ['a', 'b']);
    });
    expect(result.current.elements[0].x).toBe(10);
  });

  it('edits names, visibility, locking and rich text with no-op guards', async () => {
    const { result } = renderHook(useEditor);
    await act(async () => { await result.current.operations.renameElement('a', '  Caption  '); });
    expect(result.current.elements[0].payload.name).toBe('Caption');
    await act(async () => { await result.current.operations.renameElement('a', '  '); });
    expect(result.current.elements[0].payload.name).toBeUndefined();
    await act(async () => { await result.current.operations.toggleElementVisibility('a', false); });
    await act(async () => { await result.current.operations.toggleElementLock('b', true); });
    expect(result.current.elements[0].payload.visible).toBe(false);
    expect(result.current.elements[1].payload.locked).toBe(true);
    const body = [{ indent: 0, runs: [{ text: 'Bold', weight: 700 }] }, { indent: 0, runs: [{ text: 'Second' }] }];
    await act(async () => { await result.current.operations.setElementRichText('a', body); });
    expect(result.current.elements[0].payload).toMatchObject({ format: 'rich', text: 'Bold\nSecond', richBody: body });
    await act(async () => {
      await result.current.operations.setElementRichText('c', body);
      await result.current.operations.renameElement('missing', 'Ignored');
      await result.current.operations.toggleElementVisibility('missing', false);
      await result.current.operations.toggleElementVisibility('a', false);
      await result.current.operations.toggleElementLock('b', true);
    });
    expect(result.current.elements[2].type).toBe('shape');
  });

  it('reorders layers, cuts and pastes independently with incremented offsets', async () => {
    const { result } = renderHook(useEditor);
    await act(async () => { await result.current.operations.reorderElements(['c', 'a', 'b']); });
    expect(result.current.elements.map((e) => [e.id, e.zIndex, e.layer])).toEqual([
      ['a', 1, 'content'], ['b', 2, 'content'], ['c', 0, 'content'],
    ]);
    act(() => result.current.selectElements(['a']));
    await act(async () => { await result.current.operations.cutSelection(); });
    expect(result.current.elements.map((e) => e.id)).toEqual(['b', 'c']);
    await act(async () => { await result.current.history.pasteSelection(); });
    const first = result.current.elements.at(-1)!;
    expect(first).toMatchObject({ x: 34, y: 34, payload: { text: 'One' } });
    await act(async () => { await result.current.history.pasteSelection(); });
    expect(result.current.elements.at(-1)).toMatchObject({ x: 58, y: 58 });
    expect(result.current.elements.at(-1)!.id).not.toBe(first.id);
  });
  it('cuts only deletable selected objects and leaves a locked selection intact', async () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.selectElements(['a', 'b']));
    await act(async () => { await result.current.operations.toggleElementLock('b', true); });
    await act(async () => { await result.current.operations.cutSelection(); });
    expect(result.current.elements.map((element) => element.id)).toEqual(['b', 'c']);
    await act(async () => { await result.current.history.pasteSelection(); });
    expect(result.current.elements.at(-1)?.payload).toMatchObject({ text: 'One' });
    act(() => result.current.selectElements(['b']));
    const before = result.current.elements;
    await act(async () => { await result.current.operations.cutSelection(); });
    expect(result.current.elements).toEqual(before);
  });
  it('persists grouped and ungrouped rows and deletes single and multiple objects', async () => {
    const { result } = renderHook(usePersistedEditor);
    await act(async () => { await result.current.operations.groupSelection(undefined, 'Group'); });
    const group = result.current.elements[0];
    expect(group).toMatchObject({ type: 'group', payload: { name: 'Group' } });
    expect(api.deleteElementsBatch).toHaveBeenCalledWith(['a', 'b']);
    expect(api.createElementsBatch).toHaveBeenCalledWith([expect.objectContaining({ id: group.id, type: 'group' })]);
    await act(async () => { await result.current.operations.ungroupSelection(); });
    expect(result.current.elements.map((element) => element.type)).toEqual(['shape', 'text']);
    expect(api.deleteElementsBatch).toHaveBeenLastCalledWith([group.id]);
    expect(api.createElementsBatch).toHaveBeenLastCalledWith([
      expect.objectContaining({ type: 'shape' }), expect.objectContaining({ type: 'text' }),
    ]);
    const selected = result.current.selected;
    await act(async () => { await result.current.operations.deleteSelected(); });
    expect(result.current.elements).toEqual([]);
    expect(api.deleteElementsBatch).toHaveBeenLastCalledWith(selected);
    act(() => result.current.selectElements([]));
    await act(async () => { expect(await result.current.operations.groupSelection()).toBeNull(); });
  });

  it('deletes one persisted object through the single-object operation', async () => {
    const { result } = renderHook(usePersistedEditor);
    act(() => result.current.selectElements(['a']));
    await act(async () => { await result.current.operations.deleteSelected(); });
    expect(api.deleteElement).toHaveBeenCalledWith('a');
    expect(result.current.elements.map((element) => element.id)).toEqual(['b']);
  });

  it('skips unchanged layer orders and missing IDs', async () => {
    const { result } = renderHook(useEditor);
    await act(async () => { await result.current.operations.reorderElements(['a', 'missing']); });
    expect(result.current.elements[0]).toMatchObject({ zIndex: 0, layer: 'content' });
    await act(async () => { await result.current.operations.reorderElements(['a', 'missing']); });
    expect(result.current.elements[0]).toMatchObject({ zIndex: 0, layer: 'content' });
  });

});
