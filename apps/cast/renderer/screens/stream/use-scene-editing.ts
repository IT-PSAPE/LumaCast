import { flattenSourceNodes } from '@lumacast/stream-model';
import { useWorkbenchContext } from '@lumacast/stream-studio';

/**
 * Where scenes are edited: in Preview while Studio Mode is on, in the scene editor dialog while it is off, because
 * then the only monitor is Program.
 */
export function useSceneEditing() {
  const { runtime: { project }, features: { scenes, sources, workspace }, working } = useWorkbenchContext();
  const busy = working || scenes.transition !== null;

  function editScene(sceneId: string) {
    if (!busy && workspace.beginSceneEdit(sceneId) === true) sources.selectSource(null);
  }

  return {
    editScene,
    createScene() {
      if (project.studioMode) scenes.addScene();
      else if (!busy && workspace.beginNewScene() === true) sources.selectSource(null);
    },
    /** Selects a source where its settings can be changed. */
    editSource(sourceId: string) {
      const owner = project.scenes.find((scene) => flattenSourceNodes(scene.sources).some((source) => source.id === sourceId));
      if (!owner) return;
      if (!project.studioMode) editScene(owner.id);
      else if (owner.id !== project.activeSceneId) scenes.chooseScene(owner.id);
      sources.selectSource(sourceId);
    },
  };
}
