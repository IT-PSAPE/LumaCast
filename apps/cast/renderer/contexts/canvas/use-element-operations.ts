import { useCallback } from 'react';
import type { Id } from '@lumacast/kernel';
import type { AlignEdge, AlignTarget, DistributeAxis, RichBody, SlideElement, TextElementPayload } from '@lumacast/composition';
import type { ElementCreateInput, ElementUpdateInput } from '@lumacast/protocol';
import { alignElements, applyVisualPayload, cloneElementsWithNewIds, distributeElements, groupElements, readVisualPayload, richBodyToText, ungroupElement } from '@lumacast/composition';
import type { ActiveEditorSource } from '@lumacast/canvas';
import { createId } from '../../utils/create-id';
import type { useCast } from '../app-context';
import type { useElementHistory } from '../element/use-element-history';
import { createHistoryBatchId } from '../history-batch';
import type { DraftElementMap } from './use-element-drafts';
import { getProtectedLyricTextSelectionIds, getUnlockedSelectedElementIds } from './canvas-helpers';
import { castApi } from '@renderer/runtime/cast-gateway';

interface UseElementOperationsInput {
  activeEditorSource: ActiveEditorSource;
  isLyricsPresentation: boolean;
  baseElements: SlideElement[];
  effectiveElements: SlideElement[];
  selection: {
    selectedElementIds: Id[];
    primarySelectedElementId: Id | null;
    selectElements: (ids: Id[]) => void;
  };
  history: ReturnType<typeof useElementHistory>;
  setElementPayloadDraft: React.Dispatch<React.SetStateAction<SlideElement['payload'] | null>>;
  setDraftElements: React.Dispatch<React.SetStateAction<DraftElementMap>>;
  mutatePatch: ReturnType<typeof useCast>['mutatePatch'];
  setStatusText: (text: string) => void;
}

function toCreateInput(element: SlideElement): ElementCreateInput {
  return {
    id: element.id, slideId: element.slideId, type: element.type,
    x: element.x, y: element.y, width: element.width, height: element.height,
    rotation: element.rotation, opacity: element.opacity, zIndex: element.zIndex,
    layer: element.layer, payload: element.payload,
    sourceThemeElementId: element.sourceThemeElementId, themeOverrideKeys: element.themeOverrideKeys,
  };
}

/**
 * Selection-driven element mutations (delete, visibility, lock, rename, rich
 * text, reorder, group/ungroup, align/distribute, cut). Each is a plain
 * closure over the latest element data; the provider publishes them through
 * the stable actions context.
 */
export function useElementOperations({
  activeEditorSource, isLyricsPresentation, baseElements, effectiveElements,
  selection, history, setElementPayloadDraft, setDraftElements, mutatePatch, setStatusText,
}: UseElementOperationsInput) {
  const hasEditableSource = activeEditorSource.editable && activeEditorSource.hasSource;
  const primarySelectedElementId = selection.primarySelectedElementId;

  const deleteSelected = useCallback(async () => {
    const protectedLyricTextIds = new Set(getProtectedLyricTextSelectionIds(effectiveElements, selection.selectedElementIds, isLyricsPresentation));
    const targetIds = getUnlockedSelectedElementIds(effectiveElements, selection.selectedElementIds)
      .filter((id) => !protectedLyricTextIds.has(id));
    if (targetIds.length === 0 && protectedLyricTextIds.size > 0) {
      setStatusText('Lyrics always keep one text layer. Hide it instead of deleting it.');
      return 0;
    }
    if (targetIds.length === 0) return 0;
    history.pushHistorySnapshot();
    if (hasEditableSource) {
      activeEditorSource.replaceElements(activeEditorSource.elements.filter((el) => !targetIds.includes(el.id)));
    } else {
      await mutatePatch(() => targetIds.length === 1 ? castApi.deleteElement(targetIds[0]) : castApi.deleteElementsBatch(targetIds));
    }
    setStatusText('Deleted selected object(s)');
    selection.selectElements(selection.selectedElementIds.filter((id) => protectedLyricTextIds.has(id)));
    setDraftElements({});
    return targetIds.length;
  }, [activeEditorSource, effectiveElements, hasEditableSource, history, isLyricsPresentation, mutatePatch, selection, setDraftElements, setStatusText]);

  const writeVisualState = useCallback(async (id: Id, patch: { visible: boolean } | { locked: boolean }) => {
    const target = effectiveElements.find((el) => el.id === id);
    if (!target) return false;
    const visualState = readVisualPayload(target.type, target.payload);
    if (('visible' in patch && visualState.visible === patch.visible)
      || ('locked' in patch && visualState.locked === patch.locked)) return false;
    const nextVisualState = { ...visualState, ...patch };
    const nextPayload = applyVisualPayload(target.type, target.payload, nextVisualState);
    await history.commitElementUpdates([{ id, payload: nextPayload }]);
    if (primarySelectedElementId === id) setElementPayloadDraft(nextPayload);
    return true;
  }, [effectiveElements, history, primarySelectedElementId, setElementPayloadDraft]);

  const toggleElementVisibility = useCallback(async (id: Id, visible: boolean) => {
    if (!effectiveElements.some((el) => el.id === id)) return;
    if (await writeVisualState(id, { visible })) setStatusText(visible ? 'Object shown' : 'Object hidden');
  }, [effectiveElements, setStatusText, writeVisualState]);

  const toggleElementLock = useCallback(async (id: Id, locked: boolean) => {
    await writeVisualState(id, { locked });
  }, [writeVisualState]);

  const renameElement = useCallback(async (id: Id, name: string) => {
    const target = effectiveElements.find((el) => el.id === id);
    if (!target) return;
    const trimmed = name.trim();
    if ((target.payload.name ?? '') === trimmed) return;
    const nextPayload = { ...target.payload, name: trimmed.length > 0 ? trimmed : undefined };
    await history.commitElementUpdates([{ id, payload: nextPayload }]);
    if (primarySelectedElementId === id) setElementPayloadDraft(nextPayload);
  }, [effectiveElements, history, primarySelectedElementId, setElementPayloadDraft]);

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
    if (primarySelectedElementId === id) setElementPayloadDraft(nextPayload);
  }, [baseElements, history, primarySelectedElementId, setElementPayloadDraft]);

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

  const getEditableTargets = useCallback((elementIds: Id[] | undefined) => {
    const targetIds = elementIds ?? selection.selectedElementIds;
    const protectedLyricTextIds = new Set(getProtectedLyricTextSelectionIds(baseElements, targetIds, isLyricsPresentation));
    return baseElements.filter((el) => targetIds.includes(el.id) && !el.payload.locked && !protectedLyricTextIds.has(el.id));
  }, [baseElements, isLyricsPresentation, selection.selectedElementIds]);

  // Group/ungroup change which top-level rows exist (create+delete), so they
  // follow the same one-history-entry shape as paste/duplicate
  // (`insertClonedElements` in use-element-history.ts): push one snapshot,
  // then commit the whole change either through the staged editor's atomic
  // `replaceElements` or as a delete-then-create IPC sequence.
  const groupSelection = useCallback(async (elementIds?: Id[], name?: string): Promise<Id | null> => {
    const groupable = getEditableTargets(elementIds);
    if (groupable.length < 2) return null;
    const groupableIds = new Set(groupable.map((el) => el.id));
    const remaining = baseElements.filter((el) => !groupableIds.has(el.id));
    const zIndex = baseElements.reduce((max, el) => Math.max(max, el.zIndex), -1) + 1;
    const groupElement = groupElements(groupable, { id: createId(), name, zIndex });
    const nextElements = [...remaining, groupElement];

    history.pushHistorySnapshot();
    if (hasEditableSource) {
      activeEditorSource.replaceElements(nextElements);
    } else {
      const history = { batchId: createHistoryBatchId(), label: 'group objects' };
      await mutatePatch(() => castApi.deleteElementsBatch([...groupableIds]), history);
      await mutatePatch(() => castApi.createElementsBatch([toCreateInput(groupElement)]), history);
    }
    selection.selectElements([groupElement.id]);
    setStatusText(`Grouped ${groupable.length} object(s)`);
    return groupElement.id;
  }, [activeEditorSource, baseElements, getEditableTargets, hasEditableSource, history, mutatePatch, selection, setStatusText]);

  const ungroupSelection = useCallback(async (groupId?: Id): Promise<Id[]> => {
    const targetId = groupId ?? primarySelectedElementId;
    const group = targetId ? baseElements.find((el) => el.id === targetId) : null;
    if (!group || group.type !== 'group' || group.payload.locked) return [];
    const lifted = ungroupElement(group);
    const restoredIds = new Set<Id>();
    const timestamp = new Date().toISOString();
    const children = activeEditorSource.mode === 'theme-editor' ? lifted : lifted.map((child) => {
      // Grouping a linked slide leaves hidden source rows behind. Restore the
      // matching row when lifting its child so the theme link remains unique.
      const original = !group.sourceThemeElementId && child.sourceThemeElementId
        ? baseElements.find((element) => element.id !== group.id && element.type === child.type
          && element.sourceThemeElementId === child.sourceThemeElementId && element.payload.visible === false)
        : undefined;
      // A child of a theme-linked group has no top-level theme counterpart.
      // Detach it when lifting so the slide resolver retains its appearance.
      const copy = cloneElementsWithNewIds([child], group.slideId, timestamp, {
        detachFromTheme: Boolean(child.sourceThemeElementId && !original),
      })[0];
      if (!original) return copy;
      restoredIds.add(original.id);
      return { ...copy, id: original.id };
    });
    if (children.length === 0) return [];
    const nextElements = [...baseElements.filter((el) => el.id !== group.id && !restoredIds.has(el.id)), ...children];

    history.pushHistorySnapshot();
    if (hasEditableSource) {
      activeEditorSource.replaceElements(nextElements);
    } else {
      const history = { batchId: createHistoryBatchId(), label: 'ungroup objects' };
      await mutatePatch(() => castApi.deleteElementsBatch([group.id, ...restoredIds]), history);
      const creates = children.map(toCreateInput);
      await mutatePatch(() => castApi.createElementsBatch(creates), history);
    }
    const ids = children.map((child) => child.id);
    selection.selectElements(ids);
    setStatusText(`Ungrouped ${ids.length} object(s)`);
    return ids;
  }, [activeEditorSource, baseElements, hasEditableSource, history, mutatePatch, primarySelectedElementId, selection, setStatusText]);

  const alignSelection = useCallback(async (edge: AlignEdge, target: AlignTarget, elementIds?: Id[]) => {
    const targets = getEditableTargets(elementIds);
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
  }, [activeEditorSource.frame, getEditableTargets, history]);

  const distributeSelection = useCallback(async (axis: DistributeAxis, elementIds?: Id[]) => {
    const targets = getEditableTargets(elementIds);
    if (targets.length < 3) return;
    const distributed = distributeElements(targets, axis);
    const updates: ElementUpdateInput[] = [];
    targets.forEach((original, index) => {
      const next = distributed[index];
      if (next.x === original.x && next.y === original.y) return;
      updates.push({ id: original.id, x: next.x, y: next.y });
    });
    await history.commitElementUpdates(updates, true);
  }, [getEditableTargets, history]);

  const cutSelection = useCallback(async () => {
    const protectedLyricTextIds = new Set(getProtectedLyricTextSelectionIds(effectiveElements, selection.selectedElementIds, isLyricsPresentation));
    const targetIds = getUnlockedSelectedElementIds(effectiveElements, selection.selectedElementIds)
      .filter((id) => !protectedLyricTextIds.has(id));
    if (targetIds.length === 0 || !history.copySelection(targetIds)) return;
    await deleteSelected();
  }, [deleteSelected, effectiveElements, history, isLyricsPresentation, selection.selectedElementIds]);

  return {
    deleteSelected, toggleElementVisibility, toggleElementLock, renameElement, setElementRichText,
    reorderElements, groupSelection, ungroupSelection, alignSelection, distributeSelection, cutSelection,
  };
}
