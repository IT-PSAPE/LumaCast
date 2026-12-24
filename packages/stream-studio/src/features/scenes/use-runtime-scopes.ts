import { useMemo } from 'react';
import { flattenSourceNodes, getVisibleSourceIdsForScenes } from '@lumacast/stream-model';
import type { StreamProject } from '@lumacast/stream-model';
import { isSlideSource } from '../../source/slideshow';
import { getOriginSourceId, hiddenStandbySources, mergeRuntimeSources, preferRuntimeSourceConfigOwner, toRuntimeProject, toRuntimeScene, toRuntimeSource, type RuntimeSource } from '../../source/source-runtime';
import type { UseProgramResult } from './use-program';

/**
 * Derives every runtime-facing view of the project: the draft (editor), the
 * committed Program and the outgoing transition snapshot, plus the source id
 * sets that scope which runtimes stay alive. Pure memoised derivation, no state.
 */
export function useRuntimeScopes(project: StreamProject | null, program: UseProgramResult, sceneEditing = false) {
  const liveScene = program.programScene;
  const activeScene = project?.scenes.find((scene) => scene.id === project.activeSceneId) ?? null;
  const activeSceneId = activeScene?.id;
  const liveSceneId = liveScene?.id;
  const outgoingSceneId = program.outgoingScene?.id;
  // A scene edited in its own window is as separate from Program as Preview is.
  const hasPreview = sceneEditing || project?.studioMode === true;
  const projectScenes = project?.scenes;
  const runtimeDraftProject = useMemo(() => project ? toRuntimeProject(project) : null, [project]);
  const programScenes = program.programProject?.scenes;
  const programBaseWidth = program.programProject?.output.baseWidth;
  const programBaseHeight = program.programProject?.output.baseHeight;
  // Encoding changes do not change source runtimes or restart the Program compositor.
  const runtimeProgramScenes = useMemo(() => programScenes && programBaseWidth !== undefined && programBaseHeight !== undefined
    ? programScenes.map((scene) => toRuntimeScene(scene, { width: programBaseWidth, height: programBaseHeight }))
    : null, [programScenes, programBaseWidth, programBaseHeight]);
  const runtimeProgramProject = useMemo(() => program.programProject && runtimeProgramScenes
    ? { ...program.programProject, scenes: runtimeProgramScenes } : null, [program.programProject, runtimeProgramScenes]);
  const runtimeOutgoingProject = useMemo(() => program.outgoingProject ? toRuntimeProject(program.outgoingProject) : null, [program.outgoingProject]);
  const draftOriginIds = useMemo(() => project && activeSceneId !== undefined
    ? getVisibleSourceIdsForScenes(project.scenes, [activeSceneId]) : new Set<string>(), [project, activeSceneId]);
  const programOriginIds = useMemo(() => program.programProject && liveSceneId !== undefined
    ? getVisibleSourceIdsForScenes(program.programProject.scenes, [liveSceneId]) : new Set<string>(), [program.programProject, liveSceneId]);
  const outgoingOriginIds = useMemo(() => program.outgoingProject && outgoingSceneId !== undefined
    ? getVisibleSourceIdsForScenes(program.outgoingProject.scenes, [outgoingSceneId]) : new Set<string>(), [program.outgoingProject, outgoingSceneId]);
  const runtimeSources = useMemo(() => mergeRuntimeSources({
    draftScenes: runtimeDraftProject?.scenes ?? [], programScenes: runtimeProgramProject?.scenes ?? [], outgoingScenes: runtimeOutgoingProject?.scenes,
    draftSourceIds: draftOriginIds, programSourceIds: programOriginIds, outgoingSourceIds: outgoingOriginIds,
  }), [runtimeDraftProject?.scenes, runtimeProgramProject?.scenes, runtimeOutgoingProject?.scenes, draftOriginIds, programOriginIds, outgoingOriginIds]);
  // Program's scene first: what the audience is about to see matters most.
  const mountedSources = useMemo(() => [...runtimeSources, ...hiddenStandbySources([
    runtimeProgramScenes?.find((scene) => scene.id === liveSceneId),
    runtimeDraftProject?.scenes.find((scene) => scene.id === activeSceneId),
  ], runtimeSources)], [runtimeSources, runtimeProgramScenes, liveSceneId, runtimeDraftProject, activeSceneId]);
  const editorRuntimeSources = useMemo(() => runtimeDraftProject?.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)) ?? [], [runtimeDraftProject]);
  const referencedSourceIds = useMemo(() => new Set([
    ...editorRuntimeSources,
    ...(runtimeProgramProject?.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)) ?? []),
    ...(runtimeOutgoingProject?.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)) ?? []),
  ].map((source) => source.id)), [editorRuntimeSources, runtimeProgramProject, runtimeOutgoingProject]);
  const visibleDraftSourceIds = useMemo(() => projectScenes
    ? getVisibleSourceIdsForScenes(projectScenes, projectScenes.map((scene) => scene.id))
    : new Set<string>(), [projectScenes]);
  const visibleEditorRuntimeSources = useMemo(() => editorRuntimeSources.filter((source) => visibleDraftSourceIds.has(getOriginSourceId(source))),
    [editorRuntimeSources, visibleDraftSourceIds]);

  const programSourceIds = useMemo(() => runtimeProgramProject && liveSceneId !== undefined
    ? getVisibleSourceIdsForScenes(runtimeProgramProject.scenes, [liveSceneId]) : new Set<string>(), [runtimeProgramProject, liveSceneId]);
  const previewMediaSourceIds = useMemo(() => new Set(hasPreview
    ? editorRuntimeSources.filter((source) => draftOriginIds.has(getOriginSourceId(source))).map((source) => source.id)
    : []), [hasPreview, editorRuntimeSources, draftOriginIds]);
  const retainedSourceIds = useMemo(() => {
    const ids = new Set(programSourceIds);
    if (runtimeOutgoingProject && outgoingSceneId !== undefined) {
      for (const id of getVisibleSourceIdsForScenes(runtimeOutgoingProject.scenes, [outgoingSceneId])) ids.add(id);
    }
    return ids;
  }, [programSourceIds, runtimeOutgoingProject, outgoingSceneId]);
  const slideshowPlaybackSources = useMemo(() => {
    const visibleSources = (snapshot: UseProgramResult['programProject'], sceneId: string | undefined) => {
      if (!snapshot || !sceneId) return [];
      const ids = getVisibleSourceIdsForScenes(snapshot.scenes, [sceneId]);
      const ownersByRuntimeId = new Map<string, RuntimeSource>();
      for (const scene of snapshot.scenes) {
        for (const source of flattenSourceNodes(scene.sources)) {
          if (!ids.has(source.id) || !isSlideSource(source)) continue;
          const runtimeSource = toRuntimeSource(source);
          ownersByRuntimeId.set(
            runtimeSource.id,
            preferRuntimeSourceConfigOwner(ownersByRuntimeId.get(runtimeSource.id), runtimeSource),
          );
        }
      }
      return [...ownersByRuntimeId.values()];
    };
    // Resolve aliases within each snapshot before concatenating scopes. The
    // video bank's later-wins merge then keeps Program over outgoing, while
    // this stable owner keeps graph traversal order from choosing settings.
    return [...visibleSources(program.outgoingProject, outgoingSceneId), ...visibleSources(program.programProject, liveSceneId)];
  }, [program.programProject, program.outgoingProject, liveSceneId, outgoingSceneId]);

  return {
    activeScene, liveScene, runtimeDraftProject, runtimeProgramProject, runtimeOutgoingProject,
    draftOriginIds, programOriginIds, runtimeSources, mountedSources, editorRuntimeSources, referencedSourceIds,
    visibleDraftSourceIds, visibleEditorRuntimeSources, programSourceIds, previewMediaSourceIds,
    retainedSourceIds, slideshowPlaybackSources,
  };
}
