import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Overlay, Stage } from '@lumacast/composition';
import { useOverlayEditorValue } from '../../../../../../apps/cast/renderer/contexts/asset-editor/use-overlay-editor';
import { useStageEditorValue } from '../../../../../../apps/cast/renderer/contexts/asset-editor/use-stage-editor';

// The overlay and stage editors share one staged-edit machine. These tests pin
// the pieces it owns for both: the three-phase push order, the temp-id swap
// after a create, and auto-push when the user leaves the editor.

const NOW = '2026-01-01T00:00:00.000Z';
const calls: string[] = [];
const api = {
  deleteOverlay: vi.fn(), createOverlay: vi.fn(), updateOverlay: vi.fn(), setOverlayOrder: vi.fn(),
  deleteStage: vi.fn(), createStage: vi.fn(), updateStage: vi.fn(), setStageOrder: vi.fn(),
};

function overlay(id: string, name: string, order = 0): Overlay {
  return {
    id, slideId: `${id}:slide`, name, enabled: true, order, elements: [],
    animation: { kind: 'fade', durationMs: 300, autoClearDurationMs: null },
    createdAt: NOW, updatedAt: NOW,
  } as unknown as Overlay;
}

function stage(id: string, name: string, order = 0): Stage {
  return { id, slideId: `${id}:slide`, name, width: 1920, height: 1080, order, elements: [], createdAt: NOW, updatedAt: NOW };
}

// Resolves each call with the snapshot the main process would return afterwards.
// `onDone` lets the last call of a push update the persisted list the hook reads.
function recordCall(name: string, snapshot: Record<string, unknown>, onDone?: () => void) {
  return vi.fn(async () => { calls.push(name); onDone?.(); return snapshot; });
}

let persistedList: unknown[] = [];

const mutatePatch = vi.fn(async (action: () => Promise<unknown>) => action());

beforeEach(() => {
  calls.length = 0;
  (window as unknown as { castApi: unknown }).castApi = api;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (window as unknown as { castApi?: unknown }).castApi;
});

describe('overlay editor push', () => {
  function setup(workbenchMode: 'overlay-editor' | 'show', persisted: Overlay[]) {
    persistedList = persisted;
    const setStatusText = vi.fn();
    const hook = renderHook(({ mode }) => useOverlayEditorValue({
      persistedOverlays: persistedList as Overlay[],
      workbenchMode: mode,
      overlayDefaults: { animationKind: 'fade', durationMs: 300, autoClearDurationMs: null } as never,
      mutatePatch: mutatePatch as never,
      setStatusText,
    }), { initialProps: { mode: workbenchMode } });
    return { hook, setStatusText };
  }

  it('deletes, then creates, then updates, and follows a created overlay with the current selection', async () => {
    const a = overlay('a', 'A');
    const b = overlay('b', 'B', 1);
    const created = overlay('server-id', 'Fresh', 1);
    api.deleteOverlay.mockImplementation(recordCall('delete', { overlays: [a] }));
    api.createOverlay.mockImplementation(recordCall('create', { overlays: [a, created] }));
    api.updateOverlay.mockImplementation(recordCall('update', { overlays: [{ ...a, name: 'A2' }, created] }, () => { persistedList = [{ ...a, name: 'A2' }, created]; }));
    const { hook } = setup('overlay-editor', [a, b]);

    act(() => hook.result.current.updateOverlayDraft({ id: 'a', name: 'A2' }));
    await act(async () => { await hook.result.current.createOverlay(); });
    await act(async () => { await hook.result.current.deleteOverlay('b'); });
    await act(async () => { await hook.result.current.pushChanges(); });

    expect(calls).toEqual(['delete', 'create', 'update']);
    expect(hook.result.current.hasPendingChanges).toBe(false);
    expect(hook.result.current.currentOverlayId).toBe('server-id');
  });

  it('pushes pending changes automatically when the workbench leaves the overlay editor', async () => {
    api.updateOverlay.mockImplementation(recordCall('update', { overlays: [overlay('a', 'A2')] }));
    const { hook, setStatusText } = setup('overlay-editor', [overlay('a', 'A')]);
    act(() => hook.result.current.updateOverlayDraft({ id: 'a', name: 'A2' }));

    hook.rerender({ mode: 'show' });
    await vi.waitFor(() => expect(api.updateOverlay).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', name: 'A2' })));
    await vi.waitFor(() => expect(setStatusText).toHaveBeenLastCalledWith('Overlay changes pushed'));
  });
});

describe('stage editor', () => {
  function setup(persisted: Stage[]) {
    persistedList = persisted;
    const setStatusText = vi.fn();
    const hook = renderHook(() => useStageEditorValue({
      persistedStages: persistedList as Stage[],
      workbenchMode: 'stage-editor',
      mutatePatch: mutatePatch as never,
      setStatusText,
    }));
    return { hook, setStatusText };
  }

  it('stages create, duplicate and delete without touching the main process', async () => {
    const { hook, setStatusText } = setup([stage('a', 'A')]);
    let createdId: string | null = null;
    await act(async () => { createdId = await hook.result.current.createStage(); });
    act(() => hook.result.current.duplicateStage('a'));

    expect(hook.result.current.stages.map((s) => s.name)).toEqual(['A', 'New Stage', 'A Copy']);
    expect(hook.result.current.stages.map((s) => s.order)).toEqual([0, 1, 2]);
    expect(hook.result.current.currentStageId).toBe(hook.result.current.stages[2].id);
    await act(async () => { await hook.result.current.deleteStage(createdId!); });
    expect(hook.result.current.stages.map((s) => s.name)).toEqual(['A', 'A Copy']);
    expect(setStatusText).toHaveBeenCalledWith('Created stage');
    expect(setStatusText).toHaveBeenCalledWith('Duplicated stage');
    expect(setStatusText).toHaveBeenCalledWith('Deleted stage');
    expect(api.createStage).not.toHaveBeenCalled();
  });

  it('deletes, then creates, then updates on push, and reorders through the gateway', async () => {
    const a = stage('a', 'A');
    const b = stage('b', 'B', 1);
    const created = stage('server-id', 'New Stage', 1);
    api.deleteStage.mockImplementation(recordCall('delete', { stages: [a] }));
    api.createStage.mockImplementation(recordCall('create', { stages: [a, created] }));
    api.updateStage.mockImplementation(recordCall('update', { stages: [{ ...a, name: 'A2' }, created] }, () => { persistedList = [{ ...a, name: 'A2' }, created]; }));
    api.setStageOrder.mockResolvedValue({});
    const { hook, setStatusText } = setup([a, b]);

    act(() => hook.result.current.updateStageDraft({ id: 'a', name: 'A2' }));
    await act(async () => { await hook.result.current.createStage(); });
    await act(async () => { await hook.result.current.deleteStage('b'); });
    await act(async () => { await hook.result.current.pushChanges(); });

    expect(calls).toEqual(['delete', 'create', 'update']);
    expect(api.deleteStage).toHaveBeenCalledWith('b');
    expect(api.updateStage).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', name: 'A2' }));
    expect(hook.result.current.currentStageId).toBe('server-id');
    expect(setStatusText).toHaveBeenLastCalledWith('Stage changes pushed');

    await act(async () => { await hook.result.current.reorderStage('a', 1); });
    expect(api.setStageOrder).toHaveBeenCalledWith('a', 1);
  });
});
