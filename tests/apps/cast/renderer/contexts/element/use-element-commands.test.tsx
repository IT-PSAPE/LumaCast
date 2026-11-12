import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { cascadePlacement, createTextElement } from '../../../../../../apps/cast/renderer/contexts/element/element-factory';

vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { overlayDefaults: {} } }),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ slideElementsBySlideId: new Map() }),
}));

const { useElementCommands } = await import('../../../../../../apps/cast/renderer/contexts/element/use-element-commands');

afterEach(() => { cleanup(); });

describe('cascadePlacement', () => {
  it('keeps the default spot when nothing is there', () => {
    expect(cascadePlacement([], 210, 460, 1500, 120)).toEqual({ x: 210, y: 460 });
  });

  it('steps away from an element at the same corner, and again for the next one', () => {
    const first = cascadePlacement([{ x: 210, y: 460 }], 210, 460, 1500, 120);
    expect(first).not.toEqual({ x: 210, y: 460 });
    const second = cascadePlacement([{ x: 210, y: 460 }, first], 210, 460, 1500, 120);
    expect(second).not.toEqual(first);
    expect(second).not.toEqual({ x: 210, y: 460 });
  });

  it('stays inside the 1920x1080 output frame however many are stacked', () => {
    const existing: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < 40; i += 1) {
      const spot = cascadePlacement(existing, 210, 460, 1500, 120);
      expect(spot.x).toBeGreaterThanOrEqual(0);
      expect(spot.x + 1500).toBeLessThanOrEqual(1920);
      expect(spot.y).toBeGreaterThanOrEqual(0);
      expect(spot.y + 120).toBeLessThanOrEqual(1080);
      existing.push(spot);
    }
  });
});

describe('createText in the item editor', () => {
  function setup(elements: Array<{ x: number; y: number }>) {
    const replaceElements = vi.fn();
    const selectElements = vi.fn();
    const activeEditorSource = {
      mode: 'item-editor', editable: true, hasSource: true, elements,
      meta: { slideId: 'slide-1' }, replaceElements,
    };
    const hook = renderHook(() => useElementCommands({
      activeEditorSource: activeEditorSource as never,
      currentItemRef: { type: 'presentation', id: 'p1' },
      mutatePatch: vi.fn(),
      setStatusText: vi.fn(),
      pushHistorySnapshot: vi.fn(),
      selectElements,
    }));
    return { hook, replaceElements, selectElements };
  }

  it('selects the new element and appends it', async () => {
    const { hook, replaceElements, selectElements } = setup([]);
    await act(async () => { await hook.result.current.createText(); });
    const added = replaceElements.mock.calls[0][0].at(-1);
    expect(added.type).toBe('text');
    expect(selectElements).toHaveBeenCalledWith([added.id]);
  });

  it('does not place the new text over an existing element at the default spot', async () => {
    const base = createTextElement('slide-1');
    const { hook, replaceElements } = setup([{ x: base.x, y: base.y }]);
    await act(async () => { await hook.result.current.createText(); });
    const added = replaceElements.mock.calls[0][0].at(-1);
    expect({ x: added.x, y: added.y }).not.toEqual({ x: base.x, y: base.y });
  });

  it('adds and selects a shape in the item editor', async () => {
    const { hook, replaceElements, selectElements } = setup([]);
    await act(async () => { await hook.result.current.createShape(); });
    const added = replaceElements.mock.calls[0][0].at(-1);
    expect(added.type).toBe('shape');
    expect(selectElements).toHaveBeenCalledWith([added.id]);
  });
});

describe('createText in other editors', () => {
  function setupMode(mode: string, meta: Record<string, unknown>, elements: Array<{ x: number; y: number; zIndex?: number; type?: string }> = []) {
    const replaceElements = vi.fn();
    const selectElements = vi.fn();
    const setStatusText = vi.fn();
    const hook = renderHook(() => useElementCommands({
      activeEditorSource: { mode, editable: true, hasSource: true, elements, meta, replaceElements } as never,
      currentItemRef: null,
      mutatePatch: vi.fn(),
      setStatusText,
      pushHistorySnapshot: vi.fn(),
      selectElements,
    }));
    return { hook, replaceElements, selectElements, setStatusText };
  }

  it('overlay editor: adds overlay text above existing layers and selects it', async () => {
    const { hook, replaceElements, selectElements } = setupMode('overlay-editor', { overlay: { id: 'o1', elements: [{ zIndex: 5 }] } });
    await act(async () => { await hook.result.current.createText(); });
    const added = replaceElements.mock.calls[0][0].at(-1);
    expect(added.zIndex).toBe(6);
    expect(added.payload.text).toBe('New Overlay Text');
    expect(selectElements).toHaveBeenCalledWith([added.id]);
  });

  it('theme editor: blocks a second text element on a lyric theme', async () => {
    const { hook, replaceElements, setStatusText } = setupMode('theme-editor', { theme: { id: 't1' }, themeType: 'lyric' }, [{ x: 0, y: 0, type: 'text' }]);
    await act(async () => { await hook.result.current.createText(); });
    expect(replaceElements).not.toHaveBeenCalled();
    expect(setStatusText).toHaveBeenCalledWith('Lyric themes only support the existing lyric text element.');
  });

  it('stage editor: adds stage text and selects it', async () => {
    const { hook, replaceElements, selectElements } = setupMode('stage-editor', { stage: { id: 's1' } });
    await act(async () => { await hook.result.current.createText(); });
    expect(replaceElements).toHaveBeenCalledTimes(1);
    expect(selectElements).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the overlay editor has no overlay', async () => {
    const { hook, replaceElements } = setupMode('overlay-editor', { overlay: null });
    await act(async () => { await hook.result.current.createText(); });
    expect(replaceElements).not.toHaveBeenCalled();
  });
});
