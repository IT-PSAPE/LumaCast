// @vitest-environment jsdom
import { StrictMode, useCallback, useMemo, useRef, useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveEditorSource } from '@lumacast/canvas';
import type { SlideElement } from '@lumacast/composition';
import type { AppSnapshot, ElementUpdateInput, SnapshotPatch } from '@lumacast/protocol';
import type { DeckEditorValue } from '../../../apps/cast/renderer/contexts/asset-editor/asset-editor-types';
import { useDeckEditorValue } from '../../../apps/cast/renderer/contexts/asset-editor/use-deck-editor';
import { applyElementUpdates } from '../../../apps/cast/renderer/contexts/canvas/canvas-helpers';
import { useElementDrafts } from '../../../apps/cast/renderer/contexts/canvas/use-element-drafts';
import { useElementInspectorSync } from '../../../apps/cast/renderer/contexts/element/use-element-inspector-sync';

const fixture = vi.hoisted(() => ({
  deck: null as DeckEditorValue | null,
  update: vi.fn(async (input: ElementUpdateInput) => input as unknown as SnapshotPatch),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { updateElement: fixture.update } }));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useDeckEditor: () => fixture.deck,
}));

const element: SlideElement = {
  id: 'text', slideId: 'slide', type: 'text', x: 10, y: 20, width: 100, height: 50,
  rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
  payload: { text: 'Hello', fontFamily: 'Arial', fontSize: 20, color: '#ffffff', alignment: 'left' },
  createdAt: '2026-01-01', updatedAt: '2026-01-01',
};
const persisted = new Map([['slide', [element]]]);
const mutatePatch = async (action: () => Promise<SnapshotPatch>) => {
  await action();
  return {} as AppSnapshot;
};
const status = () => {};

function useEditor() {
  const [mode, setMode] = useState<'item-editor' | 'show'>('item-editor');
  const pushRef = useRef<() => Promise<void>>(async () => {});
  const deck = useDeckEditorValue({
    workbenchMode: mode, slideElementsBySlideId: persisted, projectSlides: [],
    presentationsById: new Map(), lyricsById: new Map(), themeForItem: () => null,
    pushDeckChangesRef: pushRef, mutatePatch, setStatusText: status,
  });
  fixture.deck = deck;
  const source = useMemo(() => ({
    mode, historyKey: mode === 'item-editor' ? 'slide' : null,
    elements: mode === 'item-editor' ? deck.getSlideElements('slide') : [],
    meta: { slideId: mode === 'item-editor' ? 'slide' : null },
  }) as unknown as ActiveEditorSource, [mode, deck]);
  const drafts = useElementDrafts(source);
  const saveElementUpdate = useCallback(async (update: ElementUpdateInput) => {
    if (source.mode !== 'item-editor') return;
    deck.replaceSlideElements('slide', applyElementUpdates(source.elements, [update]));
  }, [deck, source]);
  const inspector = useElementInspectorSync({
    selectedElementId: mode === 'item-editor' ? 'text' : null,
    sourceKey: source.historyKey, isMultiSelection: false, baseElements: drafts.baseElements,
    isCanvasInteracting: drafts.isCanvasInteracting, draftElements: drafts.draftElements,
    setDraftElements: drafts.setDraftElements, saveElementUpdate,
  });
  function stageExistingEdit() { deck.replaceSlideElements('slide', [{ ...element, y: 55 }]); }
  return { inspector, deck, stageExistingEdit, leave: () => setMode('show') };
}

beforeEach(() => { vi.useFakeTimers(); fixture.update.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); fixture.deck = null; });

describe('leaving the deck editor', () => {
  it.each([false, true])('pushes the pending inspector edit with existing changes = %s', async (existing) => {
    const { result } = renderHook(useEditor, { wrapper: StrictMode });
    if (existing) act(() => result.current.stageExistingEdit());
    act(() => result.current.inspector.setElementDraft((draft) => draft && { ...draft, x: 42 }));
    await act(async () => { result.current.leave(); });
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(fixture.update).toHaveBeenCalledTimes(1);
    expect(fixture.update).toHaveBeenCalledWith(expect.objectContaining({ id: 'text', x: 42, y: existing ? 55 : 20 }));
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(fixture.update).toHaveBeenCalledTimes(1);
  });
});
