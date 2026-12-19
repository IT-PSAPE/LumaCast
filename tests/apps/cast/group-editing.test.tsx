// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActiveEditorSource } from '@lumacast/canvas';
import {
  applyThemeToElements, preserveThemeLocalRemovals, resolveLinkedSlideElements, slideElementsText,
  stampExplicitOverrides, type GroupElementPayload, type SlideElement,
} from '@lumacast/composition';
import { useElementOperations } from '../../../apps/cast/renderer/contexts/canvas/use-element-operations';
import { useElementHistory } from '../../../apps/cast/renderer/contexts/element/use-element-history';

vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: {} }));

const text: SlideElement = {
  id: 'child', slideId: 'slide', type: 'text', x: 10, y: 10, width: 100, height: 50,
  rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
  sourceThemeElementId: 'theme-child',
  payload: { text: 'Words', fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' },
};
const first: SlideElement = { ...text, id: 'first', type: 'group', sourceThemeElementId: null, payload: { children: [text] } };
const second: SlideElement = { ...first, id: 'second' };

function useEditor(mode: 'item-editor' | 'theme-editor') {
  const [elements, setElements] = useState<SlideElement[]>([first, second]);
  const [selected, selectElements] = useState<string[]>(['first']);
  const [, setDraftElements] = useState<Record<string, Partial<SlideElement>>>({});
  const mutatePatch = async () => { throw new Error('Unexpected persistence call'); };
  const activeEditorSource = {
    mode, editable: true, hasSource: true, elements, replaceElements: setElements,
  } as unknown as ActiveEditorSource;
  const history = useElementHistory({
    baseElements: elements, effectiveElements: elements, activeEditorEntityId: 'slide', hasActiveEditorSource: true,
    historyKey: 'slide', selectedElementIds: selected, mutatePatch, setStatusText: () => {}, selectElements,
    setDraftElements, setCanvasInteracting: () => {}, saveElementUpdates: async () => {},
    replaceElements: async (next) => { setElements(next); },
    globalUndo: async () => {}, globalRedo: async () => {},
  });
  const operations = useElementOperations({
    activeEditorSource, isLyricsPresentation: false, baseElements: elements, effectiveElements: elements,
    selection: { selectedElementIds: selected, primarySelectedElementId: selected[0] ?? null, selectElements },
    history, setElementPayloadDraft: () => {}, setDraftElements, mutatePatch, setStatusText: () => {},
  });
  return { elements, history, operations };
}

function useLinkedEditor(themeElements: SlideElement[] = [first]) {
  const theme = { elements: themeElements, updatedAt: '' };
  const [stored, setStored] = useState(() => applyThemeToElements(theme, [], 'slide'));
  const elements = resolveLinkedSlideElements(theme, 'slide', stored);
  const replaceElements = (next: SlideElement[]) => setStored((previous) => {
    const before = resolveLinkedSlideElements(theme, 'slide', previous);
    return stampExplicitOverrides(theme, preserveThemeLocalRemovals(theme.elements, before, next), before);
  });
  const activeEditorSource = {
    mode: 'item-editor', editable: true, hasSource: true, elements, replaceElements,
  } as unknown as ActiveEditorSource;
  const mutatePatch = async () => { throw new Error('Unexpected persistence call'); };
  const history = { pushHistorySnapshot: () => {} } as ReturnType<typeof useElementHistory>;
  const operations = useElementOperations({
    activeEditorSource, isLyricsPresentation: false, baseElements: elements, effectiveElements: elements,
    selection: { selectedElementIds: [], primarySelectedElementId: null, selectElements: () => {} },
    history, setElementPayloadDraft: () => {}, setDraftElements: () => {}, mutatePatch, setStatusText: () => {},
  });
  return { elements, operations };
}

afterEach(cleanup);

describe('group editing', () => {
  it('ungroups legacy copies with shared child IDs independently', async () => {
    const { result } = renderHook(() => useEditor('item-editor'));
    await act(async () => { await result.current.operations.ungroupSelection('first'); });
    await act(async () => { await result.current.operations.ungroupSelection('second'); });
    expect(result.current.elements).toHaveLength(2);
    expect(new Set(result.current.elements.map((element) => element.id)).size).toBe(2);
    expect(result.current.elements.every((element) => element.id !== 'child' && !element.sourceThemeElementId)).toBe(true);
  });

  it('keeps theme child IDs when ungrouping a theme', async () => {
    const { result } = renderHook(() => useEditor('theme-editor'));
    await act(async () => { await result.current.operations.ungroupSelection('first'); });
    expect(result.current.elements.find((element) => element.type === 'text')?.id).toBe('child');
  });

  it('duplicates a group with independent children and detached theme links', async () => {
    const { result } = renderHook(() => useEditor('item-editor'));
    await act(async () => { await result.current.history.duplicateSelection(); });
    const copy = result.current.elements.at(-1)!;
    const child = (copy.payload as GroupElementPayload).children[0]!;
    expect(copy.id).not.toBe(first.id);
    expect(child.id).not.toBe(text.id);
    expect(child.sourceThemeElementId).toBeNull();
  });

  it('keeps children visible when ungrouping a theme-linked group on a slide', async () => {
    const { result } = renderHook(useLinkedEditor);
    const linkedGroup = result.current.elements[0]!;
    await act(async () => { await result.current.operations.ungroupSelection(linkedGroup.id); });
    expect(slideElementsText(result.current.elements)).toBe('Words');
  });

  it('restores the original theme links when grouping and ungrouping linked elements', async () => {
    const themeElements = [
      { ...text, id: 'theme-a', sourceThemeElementId: null },
      { ...text, id: 'theme-b', sourceThemeElementId: null, payload: { ...text.payload, text: 'More' } },
    ] as SlideElement[];
    const { result } = renderHook(() => useLinkedEditor(themeElements));
    const ids = result.current.elements.map((element) => element.id);
    await act(async () => { await result.current.operations.groupSelection(ids); });
    const group = result.current.elements.find((element) => element.type === 'group')!;
    await act(async () => { await result.current.operations.ungroupSelection(group.id); });
    const linked = result.current.elements.filter((element) => element.sourceThemeElementId);
    expect(linked.map((element) => element.id)).toEqual(ids);
    expect(linked.every((element) => element.payload.visible !== false)).toBe(true);
    expect(slideElementsText(result.current.elements)).toBe('Words\nMore');
  });
});
