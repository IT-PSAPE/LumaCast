import { createContext, useContext, useMemo, useState, useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import type { AlignEdge, AlignTarget, DistributeAxis, MediaAsset, Overlay, RichBody, Slide, SlideElement, TextElementPayload } from '@lumacast/composition';
import type { ElementCreateInput, ElementUpdateInput } from '@lumacast/protocol';
import { alignElements, applyVisualPayload, distributeElements, groupElements, readVisualPayload, richBodyToText, ungroupElement } from '@lumacast/composition';
import { sortElements } from '../../utils/slides';
import { createId } from '../../utils/create-id';
import { useCast } from '../app-context';
import { useNavigation } from '../navigation-context';
import { useDeckEditor } from '../asset-editor/asset-editor-context';
import { usePresentationRenderLayer } from '../playback/playback-context';
import { useSlides } from '../slide-context';
import { useTimers } from '../timers/timers-context';
import { useProjectContent } from '../use-project-content';
import { useWorkbench } from '../workbench-context';
import { useElementCommands } from '../element/use-element-commands';
import { useElementHistory } from '../element/use-element-history';
import { useElementInspectorSync } from '../element/use-element-inspector-sync';
import { useElementSelection } from '@lumacast/canvas';
import type { ElementContextValue } from '../../types/element-context.types';
import { cloneElements } from '../../utils/element-context-utils';
import { buildLayeredRenderScene, buildRenderScene, buildThumbnailScene } from '../../rendering/build-render-scene';
import type { RenderScene, SceneSourcePolicy, SceneSurface } from '@lumacast/composition';
import { useActiveEditorSource } from './use-active-editor-source';
import { useMediaProxyMap } from '../../hooks/use-media-proxy-map';

// ─── Types ──────────────────────────────────────────────────────────

interface RenderSceneValue {
  editScene: RenderScene;
  showScene: RenderScene;
  liveScene: RenderScene;
  programScene: RenderScene;
  getThumbnailScene: (slideId: Id, surface: SceneSurface) => RenderScene | null;
  commitProgramScene: () => void;
}

interface CanvasContextValue {
  elements: ElementContextValue;
  scenes: RenderSceneValue;
}

const EMPTY_SLIDE_ELEMENTS: SlideElement[] = [];

// ─── Context ────────────────────────────────────────────────────────

const CanvasElementsContext = createContext<ElementContextValue | null>(null);
const CanvasScenesContext = createContext<RenderSceneValue | null>(null);
const CanvasEditSceneContext = createContext<RenderScene | null>(null);
const CanvasShowSceneContext = createContext<RenderScene | null>(null);
const CanvasLiveSceneContext = createContext<RenderScene | null>(null);
const CanvasProgramSceneContext = createContext<RenderScene | null>(null);
const CanvasThumbnailSceneContext = createContext<RenderSceneValue['getThumbnailScene'] | null>(null);
const CanvasCommitProgramSceneContext = createContext<RenderSceneValue['commitProgramScene'] | null>(null);

// ─── Exports for scene utilities ────────────────────────────────────

export function thumbnailSourcePolicy(surface: SceneSurface, isCurrentSlide: boolean): SceneSourcePolicy {
  if (surface === 'deck-editor') return 'draft';
  if (surface === 'show' || surface === 'list') return 'persisted';
  if (isCurrentSlide) return 'draft';
  return 'persisted';
}

export function selectThumbnailElements(policy: SceneSourcePolicy, effectiveElements: SlideElement[], persistedElements: SlideElement[]): SlideElement[] {
  if (policy === 'draft') return effectiveElements;
  return persistedElements;
}

// ─── Provider ───────────────────────────────────────────────────────

export function CanvasProvider({ children }: { children: ReactNode }) {
  const { mutatePatch, setStatusText } = useCast();
  const { currentItemRef } = useNavigation();
  const { currentSlide, liveSlide, liveElements, slideElementsById } = useSlides();
  const {
    liveSlideElementsBySlideId: projectLiveElementsBySlideId,
    liveSlidesById: projectLiveSlidesById,
    resolveElementsForSlide,
  } = useProjectContent();
  const { getSlideElements, replaceSlideElements } = useDeckEditor();
  const { mediaLayerAsset, videoLayerAsset, videoLayerPlayback, activeOverlays, contentLayerVisible } = usePresentationRenderLayer();
  const { state: { workbenchMode } } = useWorkbench();
  const { readings: timerReadings } = useTimers();
  const activeEditorSource = useActiveEditorSource();
  const mediaProxyBySource = useMediaProxyMap();
  const isDeckEdit = activeEditorSource.mode === 'item-editor';
  const isOverlayEdit = activeEditorSource.mode === 'overlay-editor';
  const isThemeEdit = activeEditorSource.mode === 'theme-editor';

  // ════════════════════════════════════════════════════════════════════
  // Element editing
  // ════════════════════════════════════════════════════════════════════

  const [draftElements, setDraftElementsState] = useState<Record<Id, Partial<SlideElement>>>({});
  const [isCanvasInteracting, setCanvasInteracting] = useState(false);
  const previousSlideIdRef = useRef<Id | null>(null);
  const deckSlideSnapshotsRef = useRef<Map<Id, SlideElement[]>>(new Map());

  const baseElements = useMemo(() => sortElements(activeEditorSource.elements), [activeEditorSource.elements]);

  const effectiveElements = useMemo(
    () => sortElements(baseElements.map((element) => ({ ...element, ...(draftElements[element.id] ?? {}) }))),
    [baseElements, draftElements],
  );
  const currentDeckSlideId = activeEditorSource.mode === 'item-editor' ? activeEditorSource.meta.slideId : null;
  const draftElementsRef = useRef(draftElements);
  const baseElementsRef = useRef(baseElements);
  const currentDeckSlideIdRef = useRef<Id | null>(currentDeckSlideId);
  const isDeckEditRef = useRef(isDeckEdit);
  draftElementsRef.current = draftElements;
  baseElementsRef.current = baseElements;
  currentDeckSlideIdRef.current = currentDeckSlideId;
  isDeckEditRef.current = isDeckEdit;

  const setDraftElements = useCallback<React.Dispatch<React.SetStateAction<Record<Id, Partial<SlideElement>>>>>((nextDrafts) => {
    const resolvedDrafts = typeof nextDrafts === 'function' ? nextDrafts(draftElementsRef.current) : nextDrafts;
    draftElementsRef.current = resolvedDrafts;
    if (isDeckEditRef.current && currentDeckSlideIdRef.current) {
      deckSlideSnapshotsRef.current.set(
        currentDeckSlideIdRef.current,
        sortElements(baseElementsRef.current.map((element) => ({ ...element, ...(resolvedDrafts[element.id] ?? {}) }))),
      );
    }
    setDraftElementsState(resolvedDrafts);
  }, []);

  useLayoutEffect(() => {
    if (!isDeckEdit || !currentDeckSlideId) return;
    deckSlideSnapshotsRef.current.set(currentDeckSlideId, effectiveElements);
  }, [currentDeckSlideId, effectiveElements, isDeckEdit]);

  useLayoutEffect(() => {
    const previousSlideId = previousSlideIdRef.current;
    const previousSlideElements = previousSlideId
      ? deckSlideSnapshotsRef.current.get(previousSlideId) ?? EMPTY_SLIDE_ELEMENTS
      : EMPTY_SLIDE_ELEMENTS;

    if (previousSlideId && (!isDeckEdit || previousSlideId !== currentDeckSlideId)) {
      const committedSlideElements = cloneElements(previousSlideElements);
      replaceSlideElements(previousSlideId, committedSlideElements);
      setDraftElementsState((current) => removeDraftPatchesForElements(current, committedSlideElements));
      deckSlideSnapshotsRef.current.delete(previousSlideId);
    }

    if (!isDeckEdit) {
      previousSlideIdRef.current = null;
      deckSlideSnapshotsRef.current.clear();
      return;
    }

    previousSlideIdRef.current = currentDeckSlideId;
  }, [currentDeckSlideId, isDeckEdit, replaceSlideElements]);

  const selection = useElementSelection({ effectiveElements });

  const clearSelection = selection.clearSelection;
  useEffect(() => {
    if (!isOverlayEdit) return;
    const currentOverlay = activeEditorSource.meta.overlay;
    if (!currentOverlay) {
      clearSelection();
      return;
    }
    if (isOverlaySelectionValid(currentOverlay, selection.primarySelectedElementId)) return;
    clearSelection();
  }, [activeEditorSource, isOverlayEdit, clearSelection, selection.primarySelectedElementId]);

  const saveElementUpdate = useCallback(async (input: ElementUpdateInput) => {
    if (activeEditorSource.editable && activeEditorSource.hasSource) {
      activeEditorSource.replaceElements(applyElementUpdates(activeEditorSource.elements, [input]));
      return;
    }
    await mutatePatch(() => window.castApi.updateElement(input));
  }, [activeEditorSource, mutatePatch]);

  const saveElementUpdates = useCallback(async (updates: ElementUpdateInput[]) => {
    if (updates.length === 0) return;
    if (activeEditorSource.editable && activeEditorSource.hasSource) {
      activeEditorSource.replaceElements(applyElementUpdates(activeEditorSource.elements, updates));
      return;
    }
    await mutatePatch(() => {
      if (updates.length === 1) return window.castApi.updateElement(updates[0]);
      return window.castApi.updateElementsBatch(updates);
    });
  }, [activeEditorSource, mutatePatch]);

  const inspector = useElementInspectorSync({
    selectedElementId: selection.primarySelectedElementId,
    isMultiSelection: selection.selectedElementIds.length > 1,
    baseElements,
    isCanvasInteracting,
    draftElements,
    setDraftElements,
    saveElementUpdate,
  });

  const history = useElementHistory({
    baseElements,
    effectiveElements,
    activeEditorEntityId: activeEditorSource.entityId,
    hasActiveEditorSource: activeEditorSource.editable && activeEditorSource.hasSource,
    historyKey: activeEditorSource.historyKey,
    selectedElementIds: selection.selectedElementIds,
    mutatePatch,
    setStatusText,
    selectElements: selection.selectElements,
    setDraftElements,
    setCanvasInteracting,
    saveElementUpdates,
    replaceElements: activeEditorSource.editable && activeEditorSource.hasSource
      ? async (elements) => { activeEditorSource.replaceElements(elements); }
      : undefined,
  });

  const deleteSelected = useCallback(async () => {
    const protectedLyricTextIds = new Set(getProtectedLyricTextSelectionIds(
      effectiveElements, selection.selectedElementIds,
      isThemeEdit ? activeEditorSource.meta.themeType === 'lyric' : isDeckEdit && currentItemRef?.type === 'lyric',
    ));
    const targetIds = getUnlockedSelectedElementIds(effectiveElements, selection.selectedElementIds)
      .filter((id) => !protectedLyricTextIds.has(id));
    if (targetIds.length === 0 && protectedLyricTextIds.size > 0) {
      setStatusText('Lyrics always keep one text layer. Hide it instead of deleting it.');
      return;
    }
    if (targetIds.length === 0) return;
    history.pushHistorySnapshot();
    if (activeEditorSource.editable && activeEditorSource.hasSource) {
      activeEditorSource.replaceElements(activeEditorSource.elements.filter((el) => !targetIds.includes(el.id)));
    } else {
      await mutatePatch(() => targetIds.length === 1 ? window.castApi.deleteElement(targetIds[0]) : window.castApi.deleteElementsBatch(targetIds));
    }
    setStatusText('Deleted selected object(s)');
    selection.selectElements(selection.selectedElementIds.filter((id) => protectedLyricTextIds.has(id)));
    setDraftElements({});
  }, [activeEditorSource, currentItemRef, effectiveElements, history, isDeckEdit, isThemeEdit, mutatePatch, selection, setDraftElements, setStatusText]);

  const toggleElementVisibility = useCallback(async (id: Id, visible: boolean) => {
    const target = effectiveElements.find((el) => el.id === id);
    if (!target) return;
    const nextVisualState = { ...readVisualPayload(target.type, target.payload), visible };
    const nextPayload = applyVisualPayload(target.type, target.payload, nextVisualState);
    await saveElementUpdate({ id, payload: nextPayload });
    if (selection.primarySelectedElementId === id) inspector.setElementPayloadDraft(nextPayload);
    setStatusText(visible ? 'Object shown' : 'Object hidden');
  }, [effectiveElements, inspector, saveElementUpdate, selection.primarySelectedElementId, setStatusText]);

  const toggleElementLock = useCallback(async (id: Id, locked: boolean) => {
    const target = effectiveElements.find((el) => el.id === id);
    if (!target) return;
    const nextVisualState = { ...readVisualPayload(target.type, target.payload), locked };
    const nextPayload = applyVisualPayload(target.type, target.payload, nextVisualState);
    await saveElementUpdate({ id, payload: nextPayload });
    if (selection.primarySelectedElementId === id) inspector.setElementPayloadDraft(nextPayload);
  }, [effectiveElements, inspector, saveElementUpdate, selection.primarySelectedElementId]);

  const renameElement = useCallback(async (id: Id, name: string) => {
    const target = effectiveElements.find((el) => el.id === id);
    if (!target) return;
    const trimmed = name.trim();
    const nextPayload = { ...target.payload, name: trimmed.length > 0 ? trimmed : undefined };
    await saveElementUpdate({ id, payload: nextPayload });
    if (selection.primarySelectedElementId === id) inspector.setElementPayloadDraft(nextPayload);
  }, [effectiveElements, inspector, saveElementUpdate, selection.primarySelectedElementId]);

  // The agent-facing `element.setRichText` action's write path: always
  // authors a rich body (unlike the inline editor's write-on-first-rich-edit
  // optimization in `use-scene-stage-editor.ts`, which keeps a plain payload
  // until the user actually applies an override). `text` stays the
  // newline-joined plain-text projection alongside `richBody` per
  // `TextElementPayload`'s own contract.
  const setElementRichText = useCallback(async (id: Id, body: RichBody) => {
    const target = baseElements.find((el) => el.id === id);
    if (!target || target.type !== 'text') return;
    const payload = target.payload as TextElementPayload;
    const nextPayload: TextElementPayload = { ...payload, format: 'rich', richBody: body, text: richBodyToText(body) };
    await history.commitElementUpdates([{ id, payload: nextPayload }], true);
    if (selection.primarySelectedElementId === id) inspector.setElementPayloadDraft(nextPayload);
  }, [baseElements, history, inspector, selection.primarySelectedElementId]);

  // Reorders the entire stack from the given back→front id list. Stacking is
  // sorted by `layer` then `zIndex`, so we flatten every element onto a single
  // layer and write an explicit sequential zIndex — this lets the user place
  // any element anywhere, free of the background/media/content tiers.
  const reorderElements = useCallback(async (idsBackToFront: Id[]) => {
    const updates: ElementUpdateInput[] = [];
    idsBackToFront.forEach((id, index) => {
      const target = effectiveElements.find((el) => el.id === id);
      if (!target) return;
      if (target.zIndex === index && target.layer === 'content') return;
      updates.push({ id, zIndex: index, layer: 'content' });
    });
    if (updates.length === 0) return;
    await history.commitElementUpdates(updates, true);
  }, [effectiveElements, history]);

  // Group/ungroup change which top-level rows exist (create+delete), so they
  // follow the same one-history-entry shape as paste/duplicate
  // (`insertClonedElements` in use-element-history.ts): push one snapshot,
  // then commit the whole change either through the staged editor's atomic
  // `replaceElements` or as a delete-then-create IPC sequence.
  const groupSelection = useCallback(async (elementIds?: Id[], name?: string): Promise<Id | null> => {
    const targetIds = elementIds ?? selection.selectedElementIds;
    const protectedLyricTextIds = new Set(getProtectedLyricTextSelectionIds(
      baseElements, targetIds,
      isThemeEdit ? activeEditorSource.meta.themeType === 'lyric' : isDeckEdit && currentItemRef?.type === 'lyric',
    ));
    const groupable = baseElements.filter((el) => targetIds.includes(el.id) && !el.payload.locked && !protectedLyricTextIds.has(el.id));
    if (groupable.length < 2) return null;
    const groupableIds = new Set(groupable.map((el) => el.id));
    const remaining = baseElements.filter((el) => !groupableIds.has(el.id));
    const zIndex = baseElements.reduce((max, el) => Math.max(max, el.zIndex), -1) + 1;
    const groupElement = groupElements(groupable, { id: createId(), name, zIndex });
    const nextElements = [...remaining, groupElement];

    history.pushHistorySnapshot();
    if (activeEditorSource.editable && activeEditorSource.hasSource) {
      activeEditorSource.replaceElements(nextElements);
    } else {
      await mutatePatch(() => window.castApi.deleteElementsBatch([...groupableIds]));
      const create: ElementCreateInput = {
        id: groupElement.id, slideId: groupElement.slideId, type: groupElement.type,
        x: groupElement.x, y: groupElement.y, width: groupElement.width, height: groupElement.height,
        rotation: groupElement.rotation, opacity: groupElement.opacity, zIndex: groupElement.zIndex,
        layer: groupElement.layer, payload: groupElement.payload,
      };
      await mutatePatch(() => window.castApi.createElementsBatch([create]));
    }
    selection.selectElements([groupElement.id]);
    setStatusText(`Grouped ${groupable.length} object(s)`);
    return groupElement.id;
  }, [activeEditorSource, baseElements, currentItemRef, isDeckEdit, isThemeEdit, history, mutatePatch, selection, setStatusText]);

  const ungroupSelection = useCallback(async (groupId?: Id): Promise<Id[]> => {
    const targetId = groupId ?? selection.primarySelectedElementId;
    const group = targetId ? baseElements.find((el) => el.id === targetId) : null;
    if (!group || group.type !== 'group' || group.payload.locked) return [];
    const children = ungroupElement(group);
    if (children.length === 0) return [];
    const nextElements = [...baseElements.filter((el) => el.id !== group.id), ...children];

    history.pushHistorySnapshot();
    if (activeEditorSource.editable && activeEditorSource.hasSource) {
      activeEditorSource.replaceElements(nextElements);
    } else {
      await mutatePatch(() => window.castApi.deleteElementsBatch([group.id]));
      const creates: ElementCreateInput[] = children.map((child) => ({
        id: child.id, slideId: child.slideId, type: child.type,
        x: child.x, y: child.y, width: child.width, height: child.height,
        rotation: child.rotation, opacity: child.opacity, zIndex: child.zIndex,
        layer: child.layer, payload: child.payload,
      }));
      await mutatePatch(() => window.castApi.createElementsBatch(creates));
    }
    const ids = children.map((child) => child.id);
    selection.selectElements(ids);
    setStatusText(`Ungrouped ${ids.length} object(s)`);
    return ids;
  }, [activeEditorSource, baseElements, history, mutatePatch, selection, setStatusText]);

  const alignSelection = useCallback(async (edge: AlignEdge, target: AlignTarget, elementIds?: Id[]) => {
    const targetIds = elementIds ?? selection.selectedElementIds;
    const protectedLyricTextIds = new Set(getProtectedLyricTextSelectionIds(
      baseElements, targetIds,
      isThemeEdit ? activeEditorSource.meta.themeType === 'lyric' : isDeckEdit && currentItemRef?.type === 'lyric',
    ));
    const targets = baseElements.filter((el) => targetIds.includes(el.id) && !el.payload.locked && !protectedLyricTextIds.has(el.id));
    if (targets.length === 0 || (targets.length < 2 && target === 'selection')) return;
    const slide = { width: activeEditorSource.frame?.width || 1920, height: activeEditorSource.frame?.height || 1080 };
    const aligned = alignElements(targets, edge, target, slide);
    const updates: ElementUpdateInput[] = [];
    targets.forEach((original, index) => {
      const next = aligned[index];
      if (next.x === original.x && next.y === original.y) return;
      updates.push({ id: original.id, x: next.x, y: next.y });
    });
    await history.commitElementUpdates(updates, true);
  }, [activeEditorSource, baseElements, currentItemRef, history, isDeckEdit, isThemeEdit, selection]);

  const distributeSelection = useCallback(async (axis: DistributeAxis, elementIds?: Id[]) => {
    const targetIds = elementIds ?? selection.selectedElementIds;
    const protectedLyricTextIds = new Set(getProtectedLyricTextSelectionIds(
      baseElements, targetIds,
      isThemeEdit ? activeEditorSource.meta.themeType === 'lyric' : isDeckEdit && currentItemRef?.type === 'lyric',
    ));
    const targets = baseElements.filter((el) => targetIds.includes(el.id) && !el.payload.locked && !protectedLyricTextIds.has(el.id));
    if (targets.length < 3) return;
    const distributed = distributeElements(targets, axis);
    const updates: ElementUpdateInput[] = [];
    targets.forEach((original, index) => {
      const next = distributed[index];
      if (next.x === original.x && next.y === original.y) return;
      updates.push({ id: original.id, x: next.x, y: next.y });
    });
    await history.commitElementUpdates(updates, true);
  }, [activeEditorSource, baseElements, currentItemRef, history, isDeckEdit, isThemeEdit, selection]);

  const { createText, createShape, createFromMedia, createOverlay, toggleOverlay, importMedia, deleteMedia, changeMediaSrc } = useElementCommands({
    activeEditorSource, currentItemRef, mutatePatch, setStatusText, pushHistorySnapshot: history.pushHistorySnapshot,
  });

  const cutSelection = useCallback(async () => {
    history.copySelection();
    await deleteSelected();
  }, [deleteSelected, history]);

  const elementsValue = useMemo<ElementContextValue>(() => ({
    selectedElementId: selection.primarySelectedElementId,
    selectedElementIds: selection.selectedElementIds,
    primarySelectedElementId: selection.primarySelectedElementId,
    selectedElement: selection.selectedElement,
    effectiveElements, baseElements, draftElements,
    elementDraft: inspector.elementDraft,
    elementPayloadDraft: inspector.elementPayloadDraft,
    lockAspectRatio: inspector.lockAspectRatio,
    isCanvasInteracting,
    selectElement: selection.selectElement,
    selectElements: selection.selectElements,
    toggleElementSelection: selection.toggleElementSelection,
    clearSelection: selection.clearSelection,
    setDraftElements, setElementDraft: inspector.setElementDraft,
    setElementPayloadDraft: inspector.setElementPayloadDraft,
    setLockAspectRatio: inspector.setLockAspectRatio,
    setCanvasInteracting,
    commitElementUpdates: history.commitElementUpdates,
    deleteSelected, toggleElementVisibility, toggleElementLock,
    renameElement, reorderElements, setElementRichText,
    groupSelection, ungroupSelection, alignSelection, distributeSelection,
    nudgeSelection: history.nudgeSelection,
    copySelection: history.copySelection,
    cutSelection,
    pasteSelection: history.pasteSelection,
    duplicateSelection: history.duplicateSelection,
    undo: history.undo,
    redo: history.redo,
    createText, createShape,
    createFromMedia: (asset: MediaAsset, x: number, y: number) => createFromMedia(asset, x, y),
    createOverlay, toggleOverlay, importMedia, deleteMedia, changeMediaSrc,
  }), [
    baseElements, createFromMedia, createOverlay, createShape, createText, cutSelection, deleteMedia,
    deleteSelected, draftElements, effectiveElements, history, importMedia, inspector,
    isCanvasInteracting, selection, renameElement, reorderElements, setElementRichText,
    groupSelection, ungroupSelection, alignSelection, distributeSelection,
    setDraftElements, toggleElementLock, toggleElementVisibility, toggleOverlay, changeMediaSrc,
  ]);

  // ════════════════════════════════════════════════════════════════════
  // Scene rendering
  // ════════════════════════════════════════════════════════════════════

  // Live inherited themes: the item editor paints the resolved slide (current
  // theme styling with local overrides preserved) while all editing state
  // (selection, drafts, history, staged writes) keeps operating on the raw
  // persisted rows underneath — resolved rows keep stable persisted IDs, so
  // the two layers address the same elements.
  const editScene = useMemo(() => {
    if (isDeckEdit && currentDeckSlideId) {
      const resolvedBase = resolveElementsForSlide(currentDeckSlideId, baseElements);
      const withDrafts = resolvedBase.map((element) => {
        const patch = draftElements[element.id];
        return patch ? { ...element, ...patch } : element;
      });
      return buildRenderScene(activeEditorSource.frame, withDrafts, { proxyMediaBySource: mediaProxyBySource });
    }
    return buildRenderScene(activeEditorSource.frame, effectiveElements, { proxyMediaBySource: mediaProxyBySource });
  }, [activeEditorSource.frame, baseElements, currentDeckSlideId, draftElements, effectiveElements, isDeckEdit, mediaProxyBySource, resolveElementsForSlide]);

  const showScene = useMemo(() => {
    const currentElements = currentSlide ? (slideElementsById.get(currentSlide.id) ?? EMPTY_SLIDE_ELEMENTS) : EMPTY_SLIDE_ELEMENTS;
    const frame = currentSlide ? (projectLiveSlidesById.get(currentSlide.id) ?? currentSlide) : currentSlide;
    return buildRenderScene(frame, currentElements, { proxyMediaBySource: mediaProxyBySource });
  }, [currentSlide, mediaProxyBySource, projectLiveSlidesById, slideElementsById]);

  const liveScene = useMemo(() => {
    return buildLayeredRenderScene({
      slide: liveSlide ? (projectLiveSlidesById.get(liveSlide.id) ?? liveSlide) : liveSlide,
      contentElements: liveElements,
      videoAsset: videoLayerAsset,
      videoPlayback: videoLayerPlayback,
      mediaAsset: mediaLayerAsset,
      overlays: activeOverlays.map((overlay) => ({
        overlay: overlay.overlay,
        opacityMultiplier: 1,
        stackOrder: overlay.stackOrder,
        startedAt: overlay.startedAt,
      })),
      includeContent: contentLayerVisible,
      timerReadings,
    }, { proxyMediaBySource: mediaProxyBySource });
  }, [activeOverlays, contentLayerVisible, liveElements, liveSlide, mediaLayerAsset, mediaProxyBySource, projectLiveSlidesById, timerReadings, videoLayerAsset, videoLayerPlayback]);

  const isEditing = workbenchMode !== 'show';
  const [frozenProgramScene, setFrozenProgramScene] = useState<RenderScene | null>(null);
  const pendingCommitRef = useRef(false);
  // Latest live scene, so the freeze effect below fires only on edit-mode flips.
  const liveSceneRef = useRef(liveScene);
  useEffect(() => {
    liveSceneRef.current = liveScene;
  }, [liveScene]);

  useEffect(() => {
    if (isEditing) {
      setFrozenProgramScene(liveSceneRef.current);
    } else {
      setFrozenProgramScene(null);
      pendingCommitRef.current = false;
    }
  }, [isEditing]);

  useEffect(() => {
    if (pendingCommitRef.current && isEditing) {
      setFrozenProgramScene(liveScene);
      pendingCommitRef.current = false;
    }
  }, [isEditing, liveScene]);

  const commitProgramScene = useCallback(() => {
    pendingCommitRef.current = true;
  }, []);

  const hasLiveProgram = liveSlide !== null;
  const programScene = !hasLiveProgram ? liveScene : isEditing && frozenProgramScene ? frozenProgramScene : liveScene;

  // Thumbnail scene cache keyed by slide id. Each entry remembers every
  // reference that contributes to the built scene. `stableArray` in
  // useProjectContent keeps these refs stable when content is unchanged, so
  // selection and layout renders still hit the cache while derivative and
  // resolved-theme updates rebuild the media keys and frame they changed.
  const thumbnailCacheRef = useRef<Map<Id, {
    frame: Slide;
    elements: SlideElement[];
    mediaProxyBySource: ReadonlyMap<string, string>;
    scene: RenderScene;
  }>>(new Map());

  useEffect(() => {
    const cache = thumbnailCacheRef.current;
    for (const id of cache.keys()) {
      if (!projectLiveSlidesById.has(id)) cache.delete(id);
    }
  }, [projectLiveSlidesById]);

  const getThumbnailScene = useCallback((slideId: Id, surface: SceneSurface): RenderScene | null => {
    // The live projection includes generated lyric blanks as well as stored slides.
    const frame = projectLiveSlidesById.get(slideId);
    if (!frame) return null;
    const policy = thumbnailSourcePolicy(surface, currentSlide?.id === slideId);
    const elements = policy === 'draft'
      ? resolveElementsForSlide(slideId, currentSlide?.id === slideId ? effectiveElements : getSlideElements(slideId))
      : (projectLiveElementsBySlideId.get(slideId) ?? []);
    const cache = thumbnailCacheRef.current;
    const cached = cache.get(slideId);
    if (
      cached
      && cached.frame === frame
      && cached.elements === elements
      && cached.mediaProxyBySource === mediaProxyBySource
    ) {
      return cached.scene;
    }
    const scene = buildThumbnailScene(frame, elements, { proxyMediaBySource: mediaProxyBySource });
    cache.set(slideId, { frame, elements, mediaProxyBySource, scene });
    return scene;
  }, [currentSlide?.id, effectiveElements, getSlideElements, mediaProxyBySource, projectLiveElementsBySlideId, projectLiveSlidesById, resolveElementsForSlide]);

  const scenesValue = useMemo<RenderSceneValue>(() => ({
    editScene, showScene, liveScene, programScene, getThumbnailScene, commitProgramScene,
  }), [commitProgramScene, editScene, getThumbnailScene, liveScene, programScene, showScene]);

  // ════════════════════════════════════════════════════════════════════
  // Combined value
  // ════════════════════════════════════════════════════════════════════

  return (
    <CanvasElementsContext.Provider value={elementsValue}>
      <CanvasEditSceneContext.Provider value={editScene}>
        <CanvasShowSceneContext.Provider value={showScene}>
          <CanvasLiveSceneContext.Provider value={liveScene}>
            <CanvasProgramSceneContext.Provider value={programScene}>
              <CanvasThumbnailSceneContext.Provider value={getThumbnailScene}>
                <CanvasCommitProgramSceneContext.Provider value={commitProgramScene}>
                  <CanvasScenesContext.Provider value={scenesValue}>
                    {children}
                  </CanvasScenesContext.Provider>
                </CanvasCommitProgramSceneContext.Provider>
              </CanvasThumbnailSceneContext.Provider>
            </CanvasProgramSceneContext.Provider>
          </CanvasLiveSceneContext.Provider>
        </CanvasShowSceneContext.Provider>
      </CanvasEditSceneContext.Provider>
    </CanvasElementsContext.Provider>
  );
}

// ─── Hooks ──────────────────────────────────────────────────────────

export function useCanvas(): CanvasContextValue {
  const elements = useElements();
  const scenes = useRenderScenes();
  return { elements, scenes };
}

export function useElements(): ElementContextValue {
  const ctx = useContext(CanvasElementsContext);
  if (!ctx) throw new Error('useElements must be used within CanvasProvider');
  return ctx;
}

export function useRenderScenes(): RenderSceneValue {
  const ctx = useContext(CanvasScenesContext);
  if (!ctx) throw new Error('useRenderScenes must be used within CanvasProvider');
  return ctx;
}

export function useEditScene(): RenderScene {
  const ctx = useContext(CanvasEditSceneContext);
  if (!ctx) throw new Error('useEditScene must be used within CanvasProvider');
  return ctx;
}

export function useShowScene(): RenderScene {
  const ctx = useContext(CanvasShowSceneContext);
  if (!ctx) throw new Error('useShowScene must be used within CanvasProvider');
  return ctx;
}

export function useLiveScene(): RenderScene {
  const ctx = useContext(CanvasLiveSceneContext);
  if (!ctx) throw new Error('useLiveScene must be used within CanvasProvider');
  return ctx;
}

export function useProgramScene(): RenderScene {
  const ctx = useContext(CanvasProgramSceneContext);
  if (!ctx) throw new Error('useProgramScene must be used within CanvasProvider');
  return ctx;
}

export function useThumbnailScene(): RenderSceneValue['getThumbnailScene'] {
  const ctx = useContext(CanvasThumbnailSceneContext);
  if (!ctx) throw new Error('useThumbnailScene must be used within CanvasProvider');
  return ctx;
}

export function useCommitProgramScene(): RenderSceneValue['commitProgramScene'] {
  const ctx = useContext(CanvasCommitProgramSceneContext);
  if (!ctx) throw new Error('useCommitProgramScene must be used within CanvasProvider');
  return ctx;
}

// ─── Element helpers ────────────────────────────────────────────────

function applyElementUpdates(elements: SlideElement[], updates: ElementUpdateInput[]): SlideElement[] {
  if (updates.length === 0) return elements;
  const updatesById = new Map(updates.map((update) => [update.id, update]));
  return elements.map((element) => {
    const update = updatesById.get(element.id);
    if (!update) return element;
    return {
      ...element,
      x: update.x ?? element.x, y: update.y ?? element.y,
      width: update.width ?? element.width, height: update.height ?? element.height,
      rotation: update.rotation ?? element.rotation, opacity: update.opacity ?? element.opacity,
      zIndex: update.zIndex ?? element.zIndex, layer: update.layer ?? element.layer,
      payload: update.payload ?? element.payload,
    };
  });
}

export function isOverlaySelectionValid(overlay: Overlay, selectedElementId: Id | null): boolean {
  if (!selectedElementId) return false;
  if (overlay.elements.length === 0) return overlay.id === selectedElementId;
  return overlay.elements.some((el) => el.id === selectedElementId);
}

export function getProtectedLyricTextSelectionIds(effectiveElements: SlideElement[], selectedElementIds: Id[], isLyricsPresentation: boolean): Id[] {
  if (!isLyricsPresentation) return [];
  return effectiveElements.filter((el) => selectedElementIds.includes(el.id)).filter((el) => el.type === 'text').map((el) => el.id);
}

function getUnlockedSelectedElementIds(effectiveElements: SlideElement[], selectedElementIds: Id[]): Id[] {
  return effectiveElements.filter((el) => selectedElementIds.includes(el.id)).filter((el) => !el.payload.locked).map((el) => el.id);
}

function removeDraftPatchesForElements(draftElements: Record<Id, Partial<SlideElement>>, elements: SlideElement[]): Record<Id, Partial<SlideElement>> {
  const nextDrafts = { ...draftElements };
  let changed = false;
  for (const element of elements) {
    if (!(element.id in nextDrafts)) continue;
    delete nextDrafts[element.id];
    changed = true;
  }
  return changed ? nextDrafts : draftElements;
}
