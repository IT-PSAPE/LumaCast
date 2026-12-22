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
/** Another operator's change arriving while an editor is open. */
const arrive = (patch: SnapshotPatch) => act(async () => { await mutatePatch(async () => patch); });
const overlayInput = (name: string) => decodeOverlayCreateInput({ name, elements: [], animation: { kind: 'none', durationMs: 0 } }, context);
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

  it('saves only this operator\'s overlay changes over what others did meanwhile', async () => {
    mode = 'overlay-editor';
    const add = (name: string) => repository.repository.createOverlay(overlayInput(name)).upserts.overlays![0].id;
    const [edited, removed, theirs, gone] = ['Edited', 'Removed', 'Theirs', 'Gone'].map(add);
    snapshot = repository.repository.getSnapshot();
    const { result } = renderHook(useOverlayEditor, { wrapper: Wrapper });
    act(() => result.current.updateOverlayDraft({ id: edited, name: 'Mine' }));
    await act(async () => { await result.current.deleteOverlay(removed); });

    await arrive(repository.repository.createOverlay(overlayInput('Added by them')));
    await arrive(repository.repository.updateOverlay(decodeOverlayUpdateInput({ id: theirs, name: 'Renamed by them' }, context)));
    await arrive(repository.repository.deleteOverlay(gone));
    const names = ['Mine', 'Renamed by them', 'Added by them'];
    expect(result.current.overlays.map((overlay) => overlay.name)).toEqual(names);
    // Going back a step and forward again must not turn their overlay into a deletion.
    act(() => result.current.updateOverlayDraft({ id: edited, name: 'Mine again' }));
    act(() => result.current.undoDraft());
    await act(async () => { await result.current.pushChanges(); });
    expect(snapshot.overlays.map((overlay) => overlay.name)).toEqual(names);
    expect(repository.repository.getSnapshot().overlays.map((overlay) => overlay.name)).toEqual(names);
    expect(result.current.hasPendingChanges).toBe(false);
  });

  it('deletes an overlay another operator added once this operator removes it', async () => {
    mode = 'overlay-editor';
    const kept = repository.repository.createOverlay(overlayInput('Kept')).upserts.overlays![0].id;
    snapshot = repository.repository.getSnapshot();
    const { result } = renderHook(useOverlayEditor, { wrapper: Wrapper });
    act(() => result.current.updateOverlayDraft({ id: kept, name: 'Mine' }));
    const added = repository.repository.createOverlay(overlayInput('Added by them'));
    await arrive(added);
    await act(async () => { await result.current.deleteOverlay(added.upserts.overlays![0].id); });
    await act(async () => { await result.current.pushChanges(); });
    expect(snapshot.overlays.map((overlay) => overlay.name)).toEqual(['Mine']);
  });

  it('does not add an overlay again when a failed save is retried', async () => {
    mode = 'overlay-editor';
    const existing = repository.repository.createOverlay(overlayInput('Existing')).upserts.overlays![0].id;
    snapshot = repository.repository.getSnapshot();
    const { result } = renderHook(useOverlayEditor, { wrapper: Wrapper });
    act(() => result.current.updateOverlayDraft({ id: existing, name: 'Edited' }));
    act(() => result.current.duplicateOverlay(existing));
    const update = vi.spyOn(repository.repository, 'updateOverlay').mockImplementationOnce(() => { throw new Error('Offline'); });
    await act(async () => { await expect(result.current.pushChanges()).rejects.toThrow('Offline'); });
    expect(result.current.overlays).toHaveLength(2);
    await act(async () => { await result.current.pushChanges(); });
    update.mockRestore();
    expect(snapshot.overlays.map((overlay) => overlay.name)).toEqual(['Edited', 'Edited Copy']);
  });

  it('keeps a stage another operator added while this one was editing', async () => {
    mode = 'stage-editor';
    const { result } = renderHook(useStageEditor, { wrapper: Wrapper });
    await act(async () => { await result.current.createStage(); });
    await arrive(repository.repository.createStage(decodeStageCreateInput({ name: 'Theirs', width: 1920, height: 1080, elements: [] }, context)));
    await act(async () => { await result.current.pushChanges(); });
    expect(snapshot.stages).toHaveLength(2);
    expect(result.current.currentStage?.name).not.toBe('Theirs');
  });

  it('keeps the elements another operator added to the overlay being edited', async () => {
    mode = 'overlay-editor';
    const element = (id: string) => ({ ...createTextElement('overlay'), id });
    const overlay = repository.repository.createOverlay({ ...overlayInput('Lower third'), elements: [element('mine')] }).upserts.overlays![0];
    const own = overlay.elements[0];
    const theirs = (added: string[], name?: string) => repository.repository.updateOverlay(
      decodeOverlayUpdateInput({ id: overlay.id, name, elements: [own, ...added.map(element)] }, context),
    );
    snapshot = repository.repository.getSnapshot();
    const { result } = renderHook(useOverlayEditor, { wrapper: Wrapper });
    const shown = result.current.currentOverlay!.elements;
    const edit = (x: number, from: typeof shown) => act(() => result.current.updateOverlayDraft(
      { id: overlay.id, elements: from.map((row) => (row.id === own.id ? { ...row, x } : row)) }, from,
    ));
    // Added before the first edit, which was made from what the canvas showed.
    await arrive(theirs(['before'], 'Renamed by them'));
    edit(50, shown);
    // Added while the draft is open.
    await arrive(theirs(['before', 'during']));
    const now = result.current.currentOverlay!;
    expect([now.name, now.elements.map(({ id, x }) => [id, id === own.id ? x : null])])
      .toEqual(['Renamed by them', [[own.id, 50], ['before', null], ['during', null]]]);
    // What they can see, they can remove.
    act(() => result.current.updateOverlayDraft({ id: overlay.id, elements: now.elements.filter((row) => row.id !== 'before') }, now.elements));
    await act(async () => { await result.current.pushChanges(); });
    expect(snapshot.overlays[0]).toMatchObject({ name: 'Renamed by them', elements: [{ id: own.id, x: 50 }, { id: 'during' }] });
  });

  it('keeps the elements another operator added to the stage being edited', async () => {
    mode = 'stage-editor';
    const element = (id: string) => ({ ...createTextElement('stage'), id });
    const stage = repository.repository.createStage(
      decodeStageCreateInput({ name: 'Stage', width: 1920, height: 1080, elements: [element('mine')] }, context),
    ).upserts.stages![0];
    snapshot = repository.repository.getSnapshot();
    const { result } = renderHook(useStageEditor, { wrapper: Wrapper });
    const shown = result.current.currentStage!.elements;
    await arrive(repository.repository.updateStage(
      decodeStageUpdateInput({ id: stage.id, elements: [...shown, element('theirs')] }, context),
    ));
    act(() => result.current.replaceStageElements(shown.map((row) => ({ ...row, x: 50 })), shown));
    await act(async () => { await result.current.pushChanges(); });
    expect(snapshot.stages[0].elements.map((row) => row.id)).toEqual([shown[0].id, 'theirs']);
    expect(snapshot.stages[0].elements[0].x).toBe(50);
  });

  it('stages, duplicates, edits and removes stages', async () => {
    mode = 'stage-editor';
    const { result, rerender } = renderHook(useStageEditor, { wrapper: Wrapper });
    let id: string | null = null;
    await act(async () => { id = await result.current.createStage(); });
    act(() => result.current.replaceStageElements([createTextElement(id!)], []));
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
