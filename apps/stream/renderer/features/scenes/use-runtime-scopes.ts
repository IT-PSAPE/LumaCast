import { useMemo } from 'react';
import { flattenSourceNodes } from '../../../shared/source-tree';
import { getVisibleSourceIdsForScenes } from '../../../shared/scene-reference-graph';
import type { StreamProject } from '../../../shared/desktop-api';
import { isSlideSource } from '../../slideshow';
import { getOriginSourceId, mergeRuntimeSources, toRuntimeProject, toRuntimeSource } from '../../source-runtime';
import type { UseProgramResult } from './use-program';

/**
 * Derives every runtime-facing view of the project: the draft (editor), the
 * committed Program and the outgoing transition snapshot, plus the source id
 * sets that scope which runtimes stay alive. Pure memoised derivation, no state.
 */
export function useRuntimeScopes(project: StreamProject | null, program: UseProgramResult) {
  const liveScene = program.programScene;
  const activeScene = project?.scenes.find((scene) => scene.id === project.activeSceneId) ?? null;
  const runtimeDraftProject = useMemo(() => project ? toRuntimeProject(project) : null, [project]);
  const runtimeProgramProject = useMemo(() => program.programProject ? toRuntimeProject(program.programProject) : null, [program.programProject]);
  const runtimeOutgoingProject = useMemo(() => program.outgoingProject ? toRuntimeProject(program.outgoingProject) : null, [program.outgoingProject]);
  const draftOriginIds = useMemo(() => project && activeScene
    ? getVisibleSourceIdsForScenes(project.scenes, [activeScene.id]) : new Set<string>(), [project, activeScene?.id]);
  const programOriginIds = useMemo(() => program.programProject && liveScene
    ? getVisibleSourceIdsForScenes(program.programProject.scenes, [liveScene.id]) : new Set<string>(), [program.programProject, liveScene?.id]);
  const outgoingOriginIds = useMemo(() => program.outgoingProject && program.outgoingScene
    ? getVisibleSourceIdsForScenes(program.outgoingProject.scenes, [program.outgoingScene.id]) : new Set<string>(), [program.outgoingProject, program.outgoingScene?.id]);
  const runtimeSources = useMemo(() => mergeRuntimeSources({
    draftScenes: runtimeDraftProject?.scenes ?? [], programScenes: runtimeProgramProject?.scenes ?? [], outgoingScenes: runtimeOutgoingProject?.scenes,
    draftSourceIds: draftOriginIds, programSourceIds: programOriginIds, outgoingSourceIds: outgoingOriginIds,
  }), [runtimeDraftProject?.scenes, runtimeProgramProject?.scenes, runtimeOutgoingProject?.scenes, draftOriginIds, programOriginIds, outgoingOriginIds]);
  const editorRuntimeSources = useMemo(() => runtimeDraftProject?.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)) ?? [], [runtimeDraftProject]);
  const referencedSourceIds = useMemo(() => new Set([
    ...editorRuntimeSources,
    ...(runtimeProgramProject?.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)) ?? []),
    ...(runtimeOutgoingProject?.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)) ?? []),
  ].map((source) => source.id)), [editorRuntimeSources, runtimeProgramProject, runtimeOutgoingProject]);
  const visibleDraftSourceIds = useMemo(() => project
    ? getVisibleSourceIdsForScenes(project.scenes, project.scenes.map((scene) => scene.id))
    : new Set<string>(), [project?.scenes]);
  const visibleEditorRuntimeSources = useMemo(() => editorRuntimeSources.filter((source) => visibleDraftSourceIds.has(getOriginSourceId(source))),
    [editorRuntimeSources, visibleDraftSourceIds]);

  const programSourceIds = useMemo(() => runtimeProgramProject && liveScene
    ? getVisibleSourceIdsForScenes(runtimeProgramProject.scenes, [liveScene.id]) : new Set<string>(), [runtimeProgramProject, liveScene?.id]);
  const previewMediaSourceIds = useMemo(() => new Set(project?.studioMode
    ? editorRuntimeSources.filter((source) => draftOriginIds.has(getOriginSourceId(source))).map((source) => source.id)
    : []), [project?.studioMode, editorRuntimeSources, draftOriginIds]);
  const retainedSourceIds = useMemo(() => {
    const ids = new Set(programSourceIds);
    if (runtimeOutgoingProject && program.outgoingScene) {
      for (const id of getVisibleSourceIdsForScenes(runtimeOutgoingProject.scenes, [program.outgoingScene.id])) ids.add(id);
    }
    return ids;
  }, [programSourceIds, runtimeOutgoingProject, program.outgoingScene?.id]);
  const slideshowPlaybackSources = useMemo(() => {
    const visibleSources = (snapshot: typeof program.programProject, sceneId: string | undefined) => {
      if (!snapshot || !sceneId) return [];
      const ids = getVisibleSourceIdsForScenes(snapshot.scenes, [sceneId]);
      return snapshot.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)).filter((source) => ids.has(source.id) && isSlideSource(source))
        .map((source) => toRuntimeSource(source));
    };
    return [...visibleSources(program.outgoingProject, program.outgoingScene?.id), ...visibleSources(program.programProject, liveScene?.id)];
  }, [program.programProject, program.outgoingProject, liveScene?.id, program.outgoingScene?.id]);

  return {
    activeScene, liveScene, runtimeDraftProject, runtimeProgramProject, runtimeOutgoingProject,
    draftOriginIds, programOriginIds, runtimeSources, editorRuntimeSources, referencedSourceIds,
    visibleDraftSourceIds, visibleEditorRuntimeSources, programSourceIds, previewMediaSourceIds,
    retainedSourceIds, slideshowPlaybackSources,
  };
}
