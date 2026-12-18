// @vitest-environment jsdom
import { useCallback, useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import type { ElementCreateInput, ElementUpdateInput } from '@lumacast/protocol';
import { createTextElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { clearDraftElementsSyncedWithBase, hasClipboardContent, useElementHistory } from '../../../apps/cast/renderer/contexts/element/use-element-history';
import { applyElementUpdates } from '../../../apps/cast/renderer/contexts/canvas/canvas-helpers';

const api = vi.hoisted(() => ({
  deleteElementsBatch: vi.fn((ids: string[]) => ({ kind: 'delete', ids })),
  updateElementsBatch: vi.fn((updates: ElementUpdateInput[]) => ({ kind: 'update', updates })),
  createElementsBatch: vi.fn((creates: ElementCreateInput[]) => ({ kind: 'create', creates })),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: api }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function useEditor() {
  const [elements, setElements] = useState<SlideElement[]>(() => [
    { ...createTextElement('slide', { text: 'A', x: 10 }), id: 'a' },
    { ...createTextElement('slide', { text: 'B', x: 20 }), id: 'b' },
  ]);
  const [selected, selectElements] = useState(['a']);
  const [, setDraftElements] = useState<Record<string, Partial<SlideElement>>>({});
  const mutatePatch = useCallback(async (action: () => Promise<unknown>) => {
    const op = await action() as unknown as { kind: string; ids?: string[]; updates?: ElementUpdateInput[]; creates?: ElementCreateInput[] };
    setElements((current) => {
      if (op.kind === 'delete') return current.filter((el) => !op.ids!.includes(el.id));
      if (op.kind === 'update') return applyElementUpdates(current, op.updates!);
      return [...current, ...op.creates!.map((input) => ({
        ...input, id: input.id!, rotation: input.rotation ?? 0, opacity: input.opacity ?? 1,
        zIndex: input.zIndex ?? 0, layer: input.layer ?? 'content', createdAt: '', updatedAt: '',
      }))];
    });
    return {} as never;
  }, []);
  const history = useElementHistory({
    baseElements: elements, effectiveElements: elements, activeEditorEntityId: 'slide', hasActiveEditorSource: true,
    historyKey: 'slide', selectedElementIds: selected, mutatePatch, setStatusText: () => {},
    selectElements, setDraftElements, setCanvasInteracting: () => {}, saveElementUpdates: async () => {},
  });
  return { elements, setElements, history, selectElements };
}

describe('persisted element history', () => {
  it('reconciles creates, updates and deletes when undoing and redoing a mixed edit', async () => {
    const { result } = renderHook(useEditor);
    const [a, b] = result.current.elements;
    const c = { ...createTextElement('slide', { text: 'C' }), id: 'c' };
    act(() => {
      result.current.history.pushHistorySnapshot();
      result.current.setElements([{ ...a, x: 99 }, c]);
    });
    await act(async () => { await result.current.history.undo(); });
    expect(result.current.elements.map((e) => [e.id, e.x])).toEqual([['a', 10], ['b', 20]]);
    expect(api.deleteElementsBatch).toHaveBeenCalledWith(['c']);
    expect(api.updateElementsBatch).toHaveBeenCalledWith([expect.objectContaining({ id: 'a', x: 10 })]);
    expect(api.createElementsBatch).toHaveBeenCalledWith([expect.objectContaining({ id: 'b' })]);
    await act(async () => { await result.current.history.redo(); });
    expect(result.current.elements.map((e) => [e.id, e.x])).toEqual([['a', 99], ['c', c.x]]);
    expect(b.id).toBe('b');
  });

  it('copies and pastes detached elements through persistence', async () => {
    const { result } = renderHook(useEditor);
    act(() => result.current.history.copySelection());
    expect(hasClipboardContent()).toBe(true);
    await act(async () => { await result.current.history.pasteSelection(); });
    expect(result.current.elements).toHaveLength(3);
    const copy = result.current.elements[2];
    expect(copy).toMatchObject({ slideId: 'slide', x: 34, payload: { text: 'A' } });
    expect(copy.id).not.toBe('a');
    expect(api.createElementsBatch).toHaveBeenCalledOnce();
    await act(async () => { await result.current.history.duplicateSelection(); });
    expect(result.current.elements).toHaveLength(4);
    expect(result.current.elements[3].x).toBe(58);
  });

  it('clears only synchronized draft fields, including deleted elements', () => {
    const a = createTextElement('slide');
    const drafts = { [a.id]: { x: a.x, y: 33, payload: { ...a.payload } }, removed: { x: 1 } };
    expect(clearDraftElementsSyncedWithBase(drafts, [a])).toEqual({ [a.id]: { y: 33 } });
    const untouched = { [a.id]: { x: a.x + 1 } };
    expect(clearDraftElementsSyncedWithBase(untouched, [a])).toBe(untouched);
  });
});
