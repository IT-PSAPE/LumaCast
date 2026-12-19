import { useWorkbenchContext, type SceneTileStatus } from '@lumacast/stream-studio';

/** Which monitors show a scene. With Studio Mode off there is no Preview: the previewed scene is the Program scene. */
export function useSceneStatuses(): (sceneId: string) => SceneTileStatus[] {
  const { project, liveScene } = useWorkbenchContext().runtime;
  return (sceneId) => {
    const statuses: SceneTileStatus[] = [];
    if (sceneId === liveScene.id) statuses.push('program');
    if (project.studioMode && sceneId === project.activeSceneId) statuses.push('preview');
    return statuses;
  };
}
