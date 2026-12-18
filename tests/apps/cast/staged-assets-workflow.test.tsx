// @vitest-environment jsdom
import { useSyncExternalStore, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestRepository, type TestRepositoryHandle } from '@lumacast/persistence-sqlite';
import {
  applyPatch, decodeOverlayCreateInput, decodeOverlayUpdateInput, decodeStageCreateInput, decodeStageUpdateInput,
  type AppSnapshot, type SnapshotPatch,
} from '@lumacast/protocol';
import { AssetEditorProvider, useOverlayEditor, useStageEditor } from '../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context';
import { createTextElement } from '../../../apps/cast/renderer/contexts/element/element-factory';

let repository: TestRepositoryHandle;
let snapshot: AppSnapshot;
let mode: 'overlay-editor' | 'stage-editor' | 'show';
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getSnapshot = () => snapshot;
const mutatePatch = async (action: () => Promise<SnapshotPatch>) => {
  snapshot = applyPatch(snapshot, await action());
  for (const listener of listeners) listener();
  return snapshot;
};
const context = { boundary: 'rpc', operation: 'asset', path: '' };
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: {
    createOverlay: async (input: unknown) => repository.repository.createOverlay(decodeOverlayCreateInput(input, context)),
    updateOverlay: async (input: unknown) => repository.repository.updateOverlay(decodeOverlayUpdateInput(input, context)),
    deleteOverlay: async (id: string) => repository.repository.deleteOverlay(id),
    setOverlayOrder: async (id: string, order: number) => repository.repository.setOverlayOrder(id, order),
    createStage: async (input: unknown) => repository.repository.createStage(decodeStageCreateInput(input, context)),
    updateStage: async (input: unknown) => repository.repository.updateStage(decodeStageUpdateInput(input, context)),
    deleteStage: async (id: string) => repository.repository.deleteStage(id),
    setStageOrder: async (id: string, order: number) => repository.repository.setStageOrder(id, order),
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: useSyncExternalStore(subscribe, getSnapshot), mutatePatch, setStatusText: () => {} }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: mode, overlayDefaults: { animationKind: 'fade', durationMs: 300, autoClearDurationMs: null } } }),
}));
function Wrapper({ children }: PropsWithChildren) { return <AssetEditorProvider>{children}</AssetEditorProvider>; }
beforeEach(() => {
  repository = createTestRepository({ seed: false });
  snapshot = repository.repository.getSnapshot();
});
afterEach(() => { cleanup(); repository.close(); repository.cleanup(); });

describe('staged overlay and stage workflows', () => {
  it('duplicates, edits, reorders and deletes overlays', async () => {
    mode = 'overlay-editor';
    const { result, rerender } = renderHook(useOverlayEditor, { wrapper: Wrapper });
    await act(async () => { await result.current.createOverlay(); });
    const id = result.current.currentOverlayId!;
    act(() => result.current.updateOverlayDraft({ id, name: 'Lower third', elements: [createTextElement(id)] }));
    act(() => result.current.duplicateOverlay(id));
    expect(result.current.currentOverlay?.name).toBe('Lower third Copy');
    await act(async () => { await result.current.pushChanges(); });
    const [first, copy] = snapshot.overlays;
    expect(first.elements).toHaveLength(1);
    expect(copy.elements).toHaveLength(1);
    act(() => result.current.requestNameFocus(first.id));
    expect(result.current.currentOverlayId).toBe(first.id);
    expect(result.current.nameFocusRequest).toBe(1);
    await act(async () => { await result.current.reorderOverlay(copy.id, 0); });
    expect(result.current.overlays[0].id).toBe(copy.id);
    act(() => result.current.updateOverlayDraft({ id: first.id, name: 'Edited', background: null }));
    await act(async () => { await result.current.deleteOverlay(copy.id); });
    mode = 'show';
    rerender();
    await vi.waitFor(() => expect(snapshot.overlays.map((o) => o.name)).toEqual(['Edited']));
    expect(result.current.hasPendingChanges).toBe(false);
  });

  it('stages, duplicates, edits and removes stages', async () => {
    mode = 'stage-editor';
    const { result, rerender } = renderHook(useStageEditor, { wrapper: Wrapper });
    let id: string | null = null;
    await act(async () => { id = await result.current.createStage(); });
    act(() => result.current.replaceStageElements([createTextElement(id!)]));
    act(() => result.current.updateStageDraft({ id: id!, name: 'Confidence', background: { type: 'color', color: '#000000' } }));
    act(() => result.current.duplicateStage(id!));
    expect(result.current.currentStage?.name).toBe('Confidence Copy');
    await act(async () => { await result.current.pushChanges(); });
    const [first, copy] = snapshot.stages;
    expect(first.elements).toHaveLength(1);
    expect(copy.elements).toHaveLength(1);
    await act(async () => { await result.current.reorderStage(copy.id, 0); });
    expect(result.current.stages[0].id).toBe(copy.id);
    act(() => result.current.requestNameFocus(copy.id));
    await act(async () => { await result.current.deleteCurrentStage(); });
    mode = 'show';
    rerender();
    await vi.waitFor(() => expect(snapshot.stages.map((s) => s.id)).toEqual([first.id]));
  });
});
