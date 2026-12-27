import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { sceneHistoryBlockReason } from '../../shared/scene-history';
import { collectLibrarySources, librarySourceKey, type LibrarySource } from '../../library/source-library-model';
import { duplicateSource } from './source-clipboard';
import { removeSourceVisibilityHotkeys } from '../../scene/scene-hotkeys';
import { computeGroupBoundingTransform, findSourceSiblingSelection, flattenSourceLeaves, flattenSourceNodes, getSceneReferenceValidationError, groupSourceSiblings, isPageSource, MAX_SOURCE_TEXT_LENGTH, mapSourceTreeById, moveSourceTreeNode, removeSourceTreeById, reorderSourceTreeSiblings, ungroupSourceNode, type StreamProject, type StreamSource } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { announce } from '../../shared/announcer';
import { createSource } from '../../shared/source-factory';
import { selectedSourceRoots, resizeSourceSelection, translateSourceSelection } from '../../source/source-selection';
import { alignSourceSelection, distributeSourceSelection, orderSourceSelection, type SourceAlignment, type SourceDistribution, type SourceOrder } from '../../source/source-arrange';
import type { UseSourcesParams } from './types';
import type { SourceSelection } from './use-source-selection';

function selectionSummary(verb: string, name: string, count: number, dx: number, dy: number, a: number, b: number, labelA: string, labelB: string): string {
  if (count > 1) return `${verb} ${count} sources by ${dx}, ${dy}`;
  return `${verb} ${name}: ${labelA} ${Math.round(a)}, ${labelB} ${Math.round(b)}`;
}

function getPasteValidationError(project: StreamProject | null, sceneId: string, copies: StreamSource[]): string | null {
  if (project?.activeSceneId !== sceneId || !project.scenes.some((scene) => scene.id === sceneId)) return 'The target scene is no longer available.';
  const invalidText = flattenSourceNodes(copies).find((node) => node.text !== undefined && node.text.length > MAX_SOURCE_TEXT_LENGTH);
  if (invalidText) return `Text in source “${invalidText.name}” exceeds the maximum length.`;
  const scenes = project.scenes.map((scene) => scene.id === sceneId ? { ...scene, sources: [...scene.sources, ...copies] } : scene);
  return getSceneReferenceValidationError(scenes);
}

/** Structural edits on the active scene: remove, nudge/resize, clipboard, z-order, reorder and grouping. */
export function useSourceArrangement(
  params: UseSourcesParams,
  selection: SourceSelection,
  setSourceActionsMenuOpen: Dispatch<SetStateAction<boolean>>,
) {
  const {
    project, projectRef, activeScene, setProjectValue, setActionError,
    runtimes, applicationAudioInputs, applicationAudioSessions, attachRuntime, stopRuntime,
    startApplicationAudioRuntime, startSystemAudioRuntime,
  } = params;
  const { selectedSourceIds, selectedSource, canGroupSelectedSources, selectSource, commitSelection } = selection;
  const [sourceClipboardAvailable, setSourceClipboardAvailable] = useState(false);
  const sourceClipboardRef = useRef<StreamSource[]>([]);
  const selectionRef = useRef(selectedSourceIds);
  selectionRef.current = selectedSourceIds;
  const workspaceKeyRef = useRef(params.workspaceKey);
  workspaceKeyRef.current = params.workspaceKey;

  /** The active scene is not the one on air, or a draft of it. */
  const offAir = project?.studioMode === true || params.sceneEditing === true;

  const removeSources = (cut: boolean) => {
    if (selectedSourceIds.length === 0 || !activeScene) return;
    const roots = selectedSourceRoots(activeScene.sources, selectedSourceIds);
    if (roots.length === 0) return;
    const removedIds = roots.flatMap((source) => flattenSourceNodes([source]).map((node) => node.id));
    let removed = false;
    setProjectValue((current) => {
      if (current.activeSceneId !== activeScene.id || !current.scenes.includes(activeScene)) return current;
      const next = {
        ...current,
        scenes: current.scenes.map((scene) => scene.id === activeScene.id ? {
          ...scene,
          sources: roots.reduce((sources, source) => removeSourceTreeById(sources, source.id), scene.sources),
        } : scene),
        sourceVisibilityHotkeys: removeSourceVisibilityHotkeys(current.sourceVisibilityHotkeys, removedIds),
      };
      if (cut) {
        // Check the reverse operation before dropping anything. Captures and
        // hotkey assignments cannot be reconstructed by scene undo.
        const reason = sceneHistoryBlockReason({ ...next, studioMode: offAir }, current, params.programProject);
        if (reason) {
          setActionError(reason);
          return current;
        }
        copySelectedSource();
      }
      removed = true;
      return next;
    }, { historyLabel: cut ? 'cut source' : 'delete source' });
    if (!removed) return;
    for (const source of flattenSourceLeaves(roots)) stopRuntime(source.id);
    selectSource(null);
  };

  const removeSelectedSource = () => removeSources(false);

  // Library edits follow the displayed entry across scenes, independently of the dock selection.
  const editLibrarySource = (entry: LibrarySource, name: string | null) => {
    if (workspaceKeyRef.current !== params.workspaceKey || projectRef.current?.scenes !== project?.scenes) {
      setActionError('The scenes changed. Select the source again.');
      return;
    }
    if (name !== null) {
      const key = librarySourceKey({ ...entry.source, name });
      if (key !== entry.key && collectLibrarySources(project?.scenes ?? []).some((other) => other.key === key)) {
        setActionError('Another source already uses that name. Choose a different name.');
        return;
      }
    }
    const ids = [...entry.sourceIdsByScene.values()].flat();
    let removed = false;
    setProjectValue((current) => {
      if (current.scenes !== project?.scenes) return current;
      const scenes = current.scenes.map((scene) => {
        const placements = entry.sourceIdsByScene.get(scene.id);
        if (!placements) return scene;
        const sources = placements.reduce((nodes, id) => name === null
          ? removeSourceTreeById(nodes, id)
          : mapSourceTreeById(nodes, id, (source) => ({ ...source, name })), scene.sources);
        return { ...scene, sources };
      });
      if (name !== null) return { ...current, scenes };
      removed = true;
      return { ...current, scenes, sourceVisibilityHotkeys: removeSourceVisibilityHotkeys(current.sourceVisibilityHotkeys, ids) };
    }, { historyLabel: name === null ? 'delete source' : 'rename source' });
    if (!removed) return;
    for (const id of ids) stopRuntime(id);
    const kept = selectionRef.current.filter((id) => !ids.includes(id));
    if (kept.length !== selectionRef.current.length) commitSelection(kept, selection.selectedSourceId, kept.at(-1) ?? null);
  };

  const renameLibrarySource = (entry: LibrarySource, value: string) => {
    const name = value.trim().slice(0, 120);
    if (name && name !== entry.source.name) editLibrarySource(entry, name);
  };
  const deleteLibrarySource = (entry: LibrarySource) => editLibrarySource(entry, null);

  const nudgeSelectedSources = (dx: number, dy: number, historyGroup?: string) => {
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
    }, { historyGroup, historyLabel: 'move source' });
    if (selectedSource?.locked) announce(`${selectedSource.name} is locked`);
    else if (selectedSource) announce(selectionSummary('Moved', selectedSource.name, selectedSourceIds.length, dx, dy, selectedSource.transform.x + dx, selectedSource.transform.y + dy, 'X', 'Y'));
  };

  const resizeSelectedSources = (dw: number, dh: number, historyGroup?: string) => {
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
    }, { historyGroup, historyLabel: 'resize source' });
    if (selectedSource?.locked) announce(`${selectedSource.name} is locked`);
    else if (selectedSource) announce(selectionSummary('Resized', selectedSource.name, selectedSourceIds.length, dw, dh, selectedSource.transform.width + dw, selectedSource.transform.height + dh, 'width', 'height'));
  };

  const copySelectedSource = (sourceId?: string) => {
    if (!activeScene) return;
    const roots = selectedSourceRoots(activeScene.sources, sourceId ? [sourceId] : selectedSourceIds);
    if (!roots.length) return;
    sourceClipboardRef.current = structuredClone(roots);
    setSourceClipboardAvailable(true);
    setSourceActionsMenuOpen(false);
  };

  // Undo cannot reattach captures, change Program or restore resource credentials.
  // Cut the full selection or nothing. The history check on dispatch also guards
  // changes to the committed Program mixer after the menu was opened.
  const cutNodes = selectedSource && activeScene && offAir
    ? flattenSourceNodes(selectedSourceRoots(activeScene.sources, selectedSourceIds)) : [];
  const canCutSelectedSource = !!project && cutNodes.length > 0
    && selectedSourceIds.every((id) => cutNodes.some((source) => source.id === id))
    && cutNodes.every((source) =>
      !source.locked && !project.sourceVisibilityHotkeys[source.id] && !runtimes.current.has(source.id)
      && ['group', 'color', 'text'].includes(source.kind));

  const cutSelectedSource = () => {
    if (projectRef.current !== project) return;
    if (!canCutSelectedSource) {
      setActionError('Cut requires unlocked text or color sources in Preview without global shortcuts.');
      return;
    }
    removeSources(true);
  };

  const insertCopies = async (originals: StreamSource[], historyLabel: string, offset?: { x: number; y: number }) => {
    if (!activeScene || !project || !originals.length) return;
    const sceneId = activeScene.id;
    const workspaceKey = workspaceKeyRef.current;
    const copies = originals.map((original) => duplicateSource(original, undefined, offset));
    setSourceActionsMenuOpen(false);
    const validationError = getPasteValidationError(projectRef.current, sceneId, copies);
    if (validationError) {
      setActionError(`Could not paste source: ${validationError}`);
      return;
    }
    const startedRuntimeIds: string[] = [];
    try {
      const originalLeaves = flattenSourceLeaves(originals);
      const duplicatedLeaves = flattenSourceLeaves(copies);
      for (let index = 0; index < originalLeaves.length; index += 1) {
        const original = originalLeaves[index]!;
        const duplicate = duplicatedLeaves[index]!;
        const runtime = runtimes.current.get(original.id);
        // Host feeds own their runtime attachments and track lifetimes.
        if (!runtime || isPageSource(duplicate) || duplicate.kind === 'host-feed') continue;
        startedRuntimeIds.push(duplicate.id);
        if (duplicate.kind === 'application-audio') {
          const session = applicationAudioSessions.current.get(original.id);
          if (!session) throw new Error('The application-audio capture is no longer active.');
          await startApplicationAudioRuntime(duplicate, { ...session, name: duplicate.name });
        } else if (duplicate.kind === 'desktop-audio' && applicationAudioInputs.current.has(original.id)) {
          await startSystemAudioRuntime(duplicate);
        } else await attachRuntime(duplicate, runtime.clone());
      }
      // Captures may take time. Check the graph again after scene edits or a workspace switch.
      if (workspaceKeyRef.current !== workspaceKey) throw new Error('The workspace changed.');
      if (selectionRef.current !== selectedSourceIds) throw new Error('The source selection changed.');
      const error = getPasteValidationError(projectRef.current, sceneId, copies);
      if (error) throw new Error(error);
      let inserted = false;
      let insertionError: string | null = null;
      setProjectValue((current) => {
        if (workspaceKeyRef.current !== workspaceKey) {
          insertionError = 'The workspace changed.';
          return current;
        }
        insertionError = getPasteValidationError(current, sceneId, copies);
        if (insertionError) return current;
        inserted = true;
        return {
          ...current,
          scenes: current.scenes.map((scene) => scene.id === sceneId ? { ...scene, sources: [...scene.sources, ...copies] } : scene),
        };
      }, { historyLabel });
      // The workspace may decline edits while it is changing or closing.
      if (!inserted) throw new Error(insertionError ?? 'The workspace is changing or closing.');
    } catch (error) {
      for (const id of startedRuntimeIds) stopRuntime(id);
      setActionError(`Could not paste source: ${friendlyError(error)}`);
      return;
    }
    const ids = copies.map((source) => source.id);
    commitSelection(ids, ids.at(-1) ?? null, ids[0] ?? null);
    setActionError('');
  };

  const pasteSource = () => insertCopies(sourceClipboardRef.current, 'paste source');
  const duplicateSelectedSource = () => insertCopies(selectedSourceRoots(activeScene?.sources ?? [], selectedSourceIds), 'duplicate source');
  /** Places copies of sources dragged on the canvas. */
  const placeSourceCopies = (originals: StreamSource[], offset: { x: number; y: number }) => insertCopies(originals, 'duplicate source', offset);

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

  const arrangeSelection = (historyLabel: string, arrange: (sources: StreamSource[]) => StreamSource[]) => {
    if (!activeScene || selectedSourceIds.length === 0) return;
    setProjectValue((current) => {
      const scene = current.scenes.find((candidate) => candidate.id === activeScene.id);
      const sources = arrange(scene?.sources ?? []);
      return !scene || sources.every((source, index) => source === scene.sources[index]) ? current
        : { ...current, scenes: current.scenes.map((candidate) => candidate === scene ? { ...scene, sources } : candidate) };
    }, { historyLabel });
  };
  const orderSelectedSources = (order: SourceOrder) =>
    arrangeSelection('reorder sources', (sources) => orderSourceSelection(sources, selectedSourceIds, order));
  const alignSelectedSources = (alignment: SourceAlignment) => arrangeSelection('align sources', (sources) => alignSourceSelection(
    sources, selectedSourceIds, alignment, { width: project?.output.baseWidth ?? 1920, height: project?.output.baseHeight ?? 1080 }));
  const distributeSelectedSources = (direction: SourceDistribution) =>
    arrangeSelection('distribute sources', (sources) => distributeSourceSelection(sources, selectedSourceIds, direction));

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
    sourceClipboardRef.current = [];
    setSourceClipboardAvailable(false);
  };

  return {
    sourceClipboardAvailable, canCutSelectedSource, resetClipboard,
    renameLibrarySource, deleteLibrarySource, removeSelectedSource, nudgeSelectedSources, resizeSelectedSources, copySelectedSource, cutSelectedSource, duplicateSelectedSource, pasteSource, placeSourceCopies, moveSource, moveSourceTo,
    onReorderSources, orderSelectedSources, alignSelectedSources, distributeSelectedSources, groupSelectedSources, ungroupSelectedSource,
  };
}
