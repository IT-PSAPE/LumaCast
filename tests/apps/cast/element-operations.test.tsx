// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import { useElementOperations } from '../../../apps/cast/renderer/contexts/canvas/use-element-operations';

vi.mock('../../../apps/cast/renderer/runtime/cast-gateway', () => ({
  castApi: { deleteElement: vi.fn(), deleteElementsBatch: vi.fn() },
}));

function element(id: string, type: 'text' | 'shape', locked = false): SlideElement {
  return {
    id, slideId: 'slide', type, x: 10, y: 20, width: 100, height: 50,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content',
    payload: type === 'text'
      ? { text: id, fontFamily: 'Arial', fontSize: 20, color: '#ffffff', alignment: 'left', locked }
      : { fillColor: '#000000', borderColor: '#ffffff', borderWidth: 0, borderRadius: 0, locked },
    createdAt: '2026-01-01', updatedAt: '2026-01-01',
  };
}

function setup(elements: SlideElement[], selectedIds: string[], isLyricsPresentation: boolean, editable = true) {
  const replaceElements = vi.fn();
  const selectElements = vi.fn();
  const pushHistorySnapshot = vi.fn();
  const setStatusText = vi.fn();
  const setDraftElements = vi.fn();
  const mutatePatch = vi.fn(async (action: () => unknown) => { await action(); });
  const input = {
    activeEditorSource: { editable, hasSource: editable, elements, replaceElements },
    isLyricsPresentation, baseElements: elements, effectiveElements: elements,
    selection: { selectedElementIds: selectedIds, primarySelectedElementId: selectedIds[0] ?? null, selectElements },
    history: { pushHistorySnapshot }, setElementPayloadDraft: vi.fn(),
    setDraftElements, mutatePatch, setStatusText,
  } as unknown as Parameters<typeof useElementOperations>[0];
  const { result } = renderHook(() => useElementOperations(input));
  return { result, replaceElements, selectElements, pushHistorySnapshot, setStatusText, setDraftElements, mutatePatch };
}

afterEach(cleanup);

describe('element deletion count', () => {
  it('returns zero and preserves protected lyrics', async () => {
    const lyric = element('lyric', 'text');
    const { result, replaceElements, pushHistorySnapshot, setStatusText } = setup([lyric], ['lyric'], true);
    await act(async () => { expect(await result.current.deleteSelected()).toBe(0); });
    expect(replaceElements).not.toHaveBeenCalled();
    expect(pushHistorySnapshot).not.toHaveBeenCalled();
    expect(setStatusText).toHaveBeenCalledWith(expect.stringMatching(/Lyrics always keep/));
  });

  it('counts only unlocked, unprotected elements and retains the lyric selection', async () => {
    const lyric = element('lyric', 'text');
    const shape = element('shape', 'shape');
    const locked = element('locked', 'shape', true);
    const { result, replaceElements, selectElements, pushHistorySnapshot } =
      setup([lyric, shape, locked], ['lyric', 'shape', 'locked'], true);
    await act(async () => { expect(await result.current.deleteSelected()).toBe(1); });
    expect(replaceElements).toHaveBeenCalledWith([lyric, locked]);
    expect(selectElements).toHaveBeenCalledWith(['lyric']);
    expect(pushHistorySnapshot).toHaveBeenCalledOnce();
  });

  it('returns zero when all targets are locked', async () => {
    const { result, replaceElements, pushHistorySnapshot } = setup([element('locked', 'shape', true)], ['locked'], false);
    await act(async () => { expect(await result.current.deleteSelected()).toBe(0); });
    expect(replaceElements).not.toHaveBeenCalled();
    expect(pushHistorySnapshot).not.toHaveBeenCalled();
  });

  it('propagates a failed persistence operation without reporting success', async () => {
    const { result, mutatePatch, setStatusText } = setup([element('shape', 'shape')], ['shape'], false, false);
    mutatePatch.mockRejectedValueOnce(new Error('Write failed'));
    await act(async () => { await expect(result.current.deleteSelected()).rejects.toThrow('Write failed'); });
    expect(setStatusText).not.toHaveBeenCalledWith('Deleted selected object(s)');
  });
});
