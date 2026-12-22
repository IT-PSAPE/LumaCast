// @vitest-environment jsdom
import { useSyncExternalStore, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveEditorSource } from '@lumacast/canvas';
import type { SlideElement } from '@lumacast/composition';
import { CanvasProvider, useElements, useElementActions, useElementData, useSelectedElementIds, useRenderScenes, useShowScene, useProgramScene, useThumbnailScene } from '../../../apps/cast/renderer/contexts/canvas/canvas-context';
import { createTextElement } from '../../../apps/cast/renderer/contexts/element/element-factory';

const fixture = vi.hoisted(() => ({
  source: null as ActiveEditorSource | null,
  listeners: new Set<() => void>(),
  api: { updateElement: vi.fn(), updateElementsBatch: vi.fn() },
  replaceSlide: vi.fn(),
  status: vi.fn(),
  mutate: vi.fn(),
  itemRef: { type: 'presentation', id: 'item' },
}));
function subscribe(listener: () => void) { fixture.listeners.add(listener); return () => { fixture.listeners.delete(listener); }; }
function getSource() { return fixture.source!; }
function publish(source: ActiveEditorSource) {
  fixture.source = source;
  for (const listener of fixture.listeners) listener();
}
function editor(elements: SlideElement[], mode = 'stage-editor', editable = true): ActiveEditorSource {
  const entity = { id: 'entity', elements };
  return {
    mode, entityId: 'entity', historyKey: 'entity', hasSource: true, editable, elements,
    frame: { width: 1920, height: 1080 }, meta: { stage: entity, overlay: entity, theme: entity, slideId: 'entity' },
    replaceElements: (next: SlideElement[]) => publish({ ...getSource(), elements: next }),
  } as unknown as ActiveEditorSource;
}
vi.mock('../../../apps/cast/renderer/contexts/canvas/use-active-editor-source', () => ({
  useActiveEditorSource: () => useSyncExternalStore(subscribe, getSource),
}));
vi.mock('../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context', () => ({
  useDeckEditor: () => ({ replaceSlideElements: fixture.replaceSlide }),
  useAssetEditor: () => ({ deck: undefined, overlay: undefined, theme: undefined, stage: undefined }),
}));
vi.mock('../../../apps/cast/renderer/contexts/history-live-guard', () => ({ HistoryLiveGuard: () => null }));
vi.mock('../../../apps/cast/renderer/contexts/canvas/use-canvas-scenes', () => ({
  useCanvasScenes: () => ({
    editScene: {}, showScene: {}, liveScene: {}, programScene: {}, programSlideBinding: {},
    getThumbnailScene: () => null, commitProgramScene: () => {},
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ mutatePatch: fixture.mutate, setStatusText: fixture.status }),
}));
vi.mock('../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ currentItemRef: fixture.itemRef }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { overlayDefaults: {} } }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ slideElementsBySlideId: new Map() }),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: fixture.api }));
function Wrapper({ children }: PropsWithChildren) { return <CanvasProvider>{children}</CanvasProvider>; }
function useCanvas() {
  return { elements: useElements(), actions: useElementActions(), data: useElementData(),
    selection: useSelectedElementIds(), scenes: useRenderScenes(), show: useShowScene(),
    program: useProgramScene(), thumbnail: useThumbnailScene() };
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.mutate.mockImplementation(async (action: () => Promise<unknown>) => action());
  fixture.source = editor([]);
});
afterEach(cleanup);

describe('canvas provider workflows', () => {
  it('publishes stable actions and supports creation, selection, edits and undo', async () => {
    const { result } = renderHook(useCanvas, { wrapper: Wrapper });
    const actions = result.current.actions;
    expect(result.current.thumbnail('missing', 'list')).toBeNull();
    expect(result.current.show).toBe(result.current.scenes.showScene);
    expect(result.current.program).toBe(result.current.scenes.programScene);
    await act(async () => { await actions.createText(); });
    const id = result.current.selection.primarySelectedElementId!;
    expect(result.current.data.selectedElement?.id).toBe(id);
    expect(result.current.actions).toBe(actions);
    await act(async () => { await actions.nudgeSelection(10, 20); });
    expect(result.current.data.selectedElement).toMatchObject({ x: 220, y: 480 });
    await act(async () => { await actions.undo(); });
    expect(result.current.data.selectedElement).toMatchObject({ x: 210, y: 460 });
    await act(async () => { await actions.redo(); });
    expect(result.current.data.selectedElement).toMatchObject({ x: 220, y: 480 });
    await act(async () => { await actions.duplicateSelection(); });
    expect(result.current.data.baseElements).toHaveLength(2);
    await act(async () => { await actions.deleteSelected(); });
    expect(result.current.data.baseElements).toHaveLength(1);
  });

  it('clears invalid overlay selection and flushes outgoing deck drafts', () => {
    const a = createTextElement('entity');
    fixture.source = editor([a], 'overlay-editor');
    const { result } = renderHook(useCanvas, { wrapper: Wrapper });
    act(() => result.current.actions.selectElement(a.id));
    expect(result.current.selection.selectedElementId).toBe(a.id);
    act(() => publish(editor([], 'overlay-editor')));
    expect(result.current.selection.selectedElementId).toBeNull();
    act(() => publish({ ...editor([a], 'item-editor'), meta: { slideId: 'a' } } as unknown as ActiveEditorSource));
    act(() => result.current.actions.setDraftElements({ [a.id]: { x: 42 } }));
    act(() => publish({ ...editor([], 'stage-editor'), historyKey: 'stage' } as ActiveEditorSource));
    expect(fixture.replaceSlide).toHaveBeenCalledWith('a', [expect.objectContaining({ id: a.id, x: 42 })], [a]);
  });

  it('persists single and multiple updates when the source is read-only', async () => {
    const a = createTextElement('entity');
    const b = createTextElement('entity');
    fixture.source = editor([a, b], 'stage-editor', false);
    const { result } = renderHook(useCanvas, { wrapper: Wrapper });
    await act(async () => { await result.current.actions.commitElementUpdates([{ id: a.id, x: 10 }]); });
    expect(fixture.api.updateElement).toHaveBeenCalledWith({ id: a.id, x: 10 });
    await act(async () => { await result.current.actions.commitElementUpdates([{ id: a.id, x: 20 }, { id: b.id, y: 30 }]); });
    expect(fixture.api.updateElementsBatch).toHaveBeenCalledWith([{ id: a.id, x: 20 }, { id: b.id, y: 30 }]);
  });
});
