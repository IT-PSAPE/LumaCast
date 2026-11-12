import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Overlay } from '@lumacast/composition';
import { useOverlayEditorValue } from '../../../../../../apps/cast/renderer/contexts/asset-editor/use-overlay-editor';

const api = {
  setOverlayOrder: vi.fn(),
  createOverlay: vi.fn(),
  updateOverlay: vi.fn(),
  deleteOverlay: vi.fn(),
};

function makeOverlay(id: string, name: string, order = 0): Overlay {
  return {
    id, slideId: `${id}:slide`, name, enabled: true, order, elements: [],
    animation: { kind: 'fade', durationMs: 300, autoClearDurationMs: null },
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  } as unknown as Overlay;
}

function setup(persisted: Overlay[]) {
  const setStatusText = vi.fn();
  const mutatePatch = vi.fn(async (action: () => Promise<unknown>) => action());
  const hook = renderHook(({ items }) => useOverlayEditorValue({
    persistedOverlays: items,
    workbenchMode: 'overlay-editor',
    overlayDefaults: { animationKind: 'fade', durationMs: 300, autoClearDurationMs: null } as never,
    mutatePatch: mutatePatch as never,
    setStatusText,
  }), { initialProps: { items: persisted } });
  return { hook, setStatusText, mutatePatch };
}

beforeEach(() => {
  (window as unknown as { castApi: unknown }).castApi = api;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (window as unknown as { castApi?: unknown }).castApi;
});

describe('useOverlayEditorValue', () => {
  it('selects the first overlay and stages a created one without touching the main process', async () => {
    const { hook, setStatusText } = setup([makeOverlay('a', 'A')]);
    expect(hook.result.current.currentOverlayId).toBe('a');
    await act(async () => { await hook.result.current.createOverlay(); });
    expect(hook.result.current.overlays).toHaveLength(2);
    expect(hook.result.current.hasPendingChanges).toBe(true);
    expect(hook.result.current.currentOverlayId).toBe(hook.result.current.overlays[1].id);
    expect(setStatusText).toHaveBeenCalledWith('Created overlay');
    expect(api.createOverlay).not.toHaveBeenCalled();
  });

  it('duplicates and deletes in the staged set', async () => {
    const { hook } = setup([makeOverlay('a', 'A')]);
    act(() => hook.result.current.duplicateOverlay('a'));
    expect(hook.result.current.overlays.map((o) => o.name)).toEqual(['A', 'A Copy']);
    await act(async () => { await hook.result.current.deleteOverlay('a'); });
    expect(hook.result.current.overlays.map((o) => o.name)).toEqual(['A Copy']);
  });

  it('reorders through the gateway call', async () => {
    api.setOverlayOrder.mockResolvedValue({});
    const { hook, mutatePatch } = setup([makeOverlay('a', 'A', 0), makeOverlay('b', 'B', 1)]);
    await act(async () => { await hook.result.current.reorderOverlay('b', 0); });
    expect(mutatePatch).toHaveBeenCalled();
    expect(api.setOverlayOrder).toHaveBeenCalledWith('b', 0);
  });

  it('pushes creates, updates and deletes through the gateway, then clears the staged state', async () => {
    const a = makeOverlay('a', 'A');
    const b = makeOverlay('b', 'B', 1);
    api.createOverlay.mockResolvedValue({ overlays: [a, makeOverlay('new', 'Fresh', 1)] });
    api.updateOverlay.mockResolvedValue({ overlays: [{ ...a, name: 'A2' }] });
    api.deleteOverlay.mockResolvedValue({ overlays: [a] });
    const { hook, setStatusText } = setup([a, b]);

    act(() => hook.result.current.updateOverlayDraft({ id: 'a', name: 'A2' }));
    await act(async () => { await hook.result.current.deleteOverlay('b'); });
    await act(async () => { await hook.result.current.createOverlay(); });
    await act(async () => { await hook.result.current.pushChanges(); });

    expect(api.deleteOverlay).toHaveBeenCalledWith('b');
    expect(api.createOverlay).toHaveBeenCalledTimes(1);
    expect(api.updateOverlay).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', name: 'A2' }));
    expect(hook.result.current.isPushingChanges).toBe(false);
    expect(setStatusText).toHaveBeenLastCalledWith('Overlay changes pushed');
  });

  it('does nothing on push when nothing is staged', async () => {
    const { hook } = setup([makeOverlay('a', 'A')]);
    await act(async () => { await hook.result.current.pushChanges(); });
    expect(api.createOverlay).not.toHaveBeenCalled();
    expect(api.updateOverlay).not.toHaveBeenCalled();
    expect(api.deleteOverlay).not.toHaveBeenCalled();
  });
});
