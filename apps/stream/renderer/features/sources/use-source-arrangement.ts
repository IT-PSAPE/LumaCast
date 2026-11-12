import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { duplicateSource } from './source-clipboard';
import { removeSourceVisibilityHotkeys } from '../../scene/scene-hotkeys';
import { computeGroupBoundingTransform, findSourceSiblingSelection, flattenSourceLeaves, flattenSourceNodes, groupSourceSiblings, moveSourceTreeNode, removeSourceTreeById, reorderSourceTreeSiblings, ungroupSourceNode } from '../../../shared/source-tree';
import { type StreamSource } from '../../../shared/desktop-api';
import { friendlyError } from '../../shared/friendly-error';
import { announce } from '../../shared/announcer';
import { createSource } from '../../shared/source-factory';
import { selectedSourceRoots, resizeSourceSelection, translateSourceSelection } from '../../source/source-selection';
import type { UseSourcesParams } from './types';
import type { SourceSelection } from './use-source-selection';

function selectionSummary(verb: string, name: string, count: number, dx: number, dy: number, a: number, b: number, labelA: string, labelB: string): string {
  if (count > 1) return `${verb} ${count} sources by ${dx}, ${dy}`;
  return `${verb} ${name}: ${labelA} ${Math.round(a)}, ${labelB} ${Math.round(b)}`;
}

/** Structural edits on the active scene: remove, nudge/resize, clipboard, z-order, reorder and grouping. */
export function useSourceArrangement(
  params: UseSourcesParams,
  selection: SourceSelection,
  setSourceActionsMenuOpen: Dispatch<SetStateAction<boolean>>,
) {
  const {
    project, activeScene, setProjectValue, setActionError,
    runtimes, applicationAudioInputs, applicationAudioSessions, attachRuntime, stopRuntime,
    startApplicationAudioRuntime, startSystemAudioRuntime,
  } = params;
  const { selectedSourceIds, selectedSource, canGroupSelectedSources, selectSource, commitSelection } = selection;
  const [sourceClipboardAvailable, setSourceClipboardAvailable] = useState(false);
  const sourceClipboardRef = useRef<StreamSource | null>(null);

  const removeSelectedSource = () => {
    if (selectedSourceIds.length === 0 || !activeScene) return;
    const roots = selectedSourceRoots(activeScene.sources, selectedSourceIds);
    if (roots.length === 0) return;
    const removedIds = roots.flatMap((source) => flattenSourceNodes([source]).map((node) => node.id));
    for (const source of roots.flatMap((root) => flattenSourceLeaves([root]))) stopRuntime(source.id);
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => scene.id === activeScene.id ? {
        ...scene,
        sources: roots.reduce((sources, source) => removeSourceTreeById(sources, source.id), scene.sources),
      } : scene),
      sourceVisibilityHotkeys: removeSourceVisibilityHotkeys(current.sourceVisibilityHotkeys, removedIds),
    }));
    selectSource(null);
  };

  const nudgeSelectedSources = (dx: number, dy: number) => {
    if (!activeScene || selectedSourceIds.length === 0 || (dx === 0 && dy === 0)) return;
    setProjectValue((current) => {
      let changed = false;
      const scenes = current.scenes.map((scene) => {
        if (scene.id !== activeScene.id) return scene;
        const sources = translateSourceSelection(scene.sources, selectedSourceIds, dx, dy);
        if (sources.every((source, index) => source === scene.sources[index])) return scene;
        changed = true;
        return { ...scene, sources };
      });
      return changed ? { ...current, scenes } : current;
    });
    if (selectedSource?.locked) announce(`${selectedSource.name} is locked`);
    else if (selectedSource) announce(selectionSummary('Moved', selectedSource.name, selectedSourceIds.length, dx, dy, selectedSource.transform.x + dx, selectedSource.transform.y + dy, 'X', 'Y'));
  };

  const resizeSelectedSources = (dw: number, dh: number) => {
    if (!activeScene || selectedSourceIds.length === 0 || (dw === 0 && dh === 0)) return;
    setProjectValue((current) => {
      let changed = false;
      const scenes = current.scenes.map((scene) => {
        if (scene.id !== activeScene.id) return scene;
        const sources = resizeSourceSelection(scene.sources, selectedSourceIds, dw, dh);
        if (sources.every((source, index) => source === scene.sources[index])) return scene;
        changed = true;
        return { ...scene, sources };
      });
      return changed ? { ...current, scenes } : current;
    });
    if (selectedSource?.locked) announce(`${selectedSource.name} is locked`);
    else if (selectedSource) announce(selectionSummary('Resized', selectedSource.name, selectedSourceIds.length, dw, dh, selectedSource.transform.width + dw, selectedSource.transform.height + dh, 'width', 'height'));
  };

  const copySelectedSource = (sourceId?: string) => {
    const source = sourceId
      ? flattenSourceNodes(activeScene?.sources ?? []).find((item) => item.id === sourceId) ?? null
      : selectedSource;
    if (!source) return;
    sourceClipboardRef.current = structuredClone(source);
    setSourceClipboardAvailable(true);
    setSourceActionsMenuOpen(false);
  };

  const pasteSource = async () => {
    if (!activeScene || !project || !sourceClipboardRef.current) return;
    const source = duplicateSource(sourceClipboardRef.current);
    setSourceActionsMenuOpen(false);
    try {
      const originalLeaves = flattenSourceLeaves([sourceClipboardRef.current]);
      const duplicatedLeaves = flattenSourceLeaves([source]);
      for (let index = 0; index < originalLeaves.length; index += 1) {
        const original = originalLeaves[index]!;
        const duplicate = duplicatedLeaves[index]!;
        const runtime = runtimes.current.get(original.id);
        if (!runtime || duplicate.kind === 'browser') continue;
        if (duplicate.kind === 'application-audio') {
          const session = applicationAudioSessions.current.get(original.id);
          if (!session) throw new Error('The application-audio capture is no longer active.');
          await startApplicationAudioRuntime(duplicate, { ...session, name: duplicate.name });
        } else if (duplicate.kind === 'desktop-audio' && applicationAudioInputs.current.has(original.id)) {
          await startSystemAudioRuntime(duplicate);
        } else await attachRuntime(duplicate, runtime.clone());
      }
    } catch (error) {
      for (const duplicate of flattenSourceLeaves([source])) stopRuntime(duplicate.id);
      setActionError(`Could not duplicate source: ${friendlyError(error)}`);
      return;
    }
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => scene.id === current.activeSceneId ? { ...scene, sources: [...scene.sources, source] } : scene),
    }));
    selectSource(source.id);
  };

  const moveSource = (sourceId: string, direction: -1 | 1) => {
    if (!activeScene) return;
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => scene.id === activeScene.id
        ? { ...scene, sources: moveSourceTreeNode(scene.sources, sourceId, direction) }
        : scene),
    }));
  };

  // Moves a source to the top/bottom of its sibling stack in one tree update:
  // `moveSourceTreeNode` only steps one position, so this applies it repeatedly
  // (bounded by the scene's node count) until the id-order stops changing.
  const moveSourceTo = (sourceId: string, position: 'top' | 'bottom') => {
    if (!activeScene) return;
    const direction: -1 | 1 = position === 'top' ? 1 : -1;
    const maxSteps = flattenSourceNodes(activeScene.sources).length;
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => {
        if (scene.id !== activeScene.id) return scene;
        let sources = scene.sources;
        let signature = flattenSourceNodes(sources).map((node) => node.id).join('|');
        for (let step = 0; step < maxSteps; step += 1) {
          const next = moveSourceTreeNode(sources, sourceId, direction);
          const nextSignature = flattenSourceNodes(next).map((node) => node.id).join('|');
          if (nextSignature === signature) break;
          sources = next;
          signature = nextSignature;
        }
        return { ...scene, sources };
      }),
    }));
  };

  /** Persists a pointer-drag reorder from the Sources dock: rewrites the complete sibling order under `parentId` (null = scene root). */
  const onReorderSources = (parentId: string | null, orderedIds: string[]) => {
    if (!activeScene) return;
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => scene.id === activeScene.id
        ? { ...scene, sources: reorderSourceTreeSiblings(scene.sources, parentId, orderedIds) }
        : scene),
    }));
  };

  const groupSelectedSources = () => {
    if (!canGroupSelectedSources || !activeScene || !project) return;
    const selectedSources = findSourceSiblingSelection(activeScene.sources, selectedSourceIds)?.sources ?? [];
    if (selectedSources.length < 2) return;
    const bounds = computeGroupBoundingTransform(selectedSources) ?? { x: 0, y: 0, width: 1, height: 1 };
    const existingGroupNames = new Set(flattenSourceNodes(activeScene.sources).map((source) => source.name));
    let groupName = 'Group';
    let suffix = 2;
    while (existingGroupNames.has(groupName)) groupName = `Group ${suffix++}`;
    const group = createSource('group', project.output, groupName, { children: selectedSources, transform: bounds });
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => {
        if (scene.id !== current.activeSceneId) return scene;
        const sources = groupSourceSiblings(scene.sources, selectedSourceIds, group);
        return sources ? { ...scene, sources } : scene;
      }),
    }));
    selectSource(group.id);
    setSourceActionsMenuOpen(false);
  };

  const ungroupSelectedSource = (sourceId?: string) => {
    const source = sourceId
      ? flattenSourceNodes(activeScene?.sources ?? []).find((item) => item.id === sourceId) ?? null
      : selectedSource;
    if (!source || source.kind !== 'group' || !activeScene) return;
    const children = source.children ?? [];
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => {
        if (scene.id !== current.activeSceneId) return scene;
        const sources = ungroupSourceNode(scene.sources, source.id);
        return sources ? { ...scene, sources } : scene;
      }),
      sourceVisibilityHotkeys: removeSourceVisibilityHotkeys(current.sourceVisibilityHotkeys, [source.id]),
    }));
    commitSelection(children.map((source) => source.id), children.at(-1)?.id ?? null, children[0]?.id ?? null);
    setSourceActionsMenuOpen(false);
  };

  const resetClipboard = () => {
    sourceClipboardRef.current = null;
    setSourceClipboardAvailable(false);
  };

  return {
    sourceClipboardAvailable, resetClipboard,
    removeSelectedSource, nudgeSelectedSources, resizeSelectedSources, copySelectedSource, pasteSource, moveSource, moveSourceTo,
    onReorderSources, groupSelectedSources, ungroupSelectedSource,
  };
}
