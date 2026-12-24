import { flattenSourceNodes, projectWithSceneAdded, type StreamProject, type StreamScene } from '@lumacast/stream-model';
import { sceneHistoryChange, withCurrentLiveFields, sourcesById, type SceneHistory } from './scene-history';

/**
 * One scene being edited away from Program. The project carries the draft, so every source control works on it, while
 * Program and the saved file follow `committedProject`, which still holds the scene as it was.
 */
export interface SceneEdit {
  sceneId: string;
  /** The scene as it was, or null for a new scene. */
  original: StreamScene | null;
  /** Global shortcuts of the original's sources. Deleting a source in the draft drops them there. */
  hotkeys: StreamProject['sourceVisibilityHotkeys'];
  /** Undo within the edit. */
  history: SceneHistory;
}

const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

export function beginSceneEdit(project: StreamProject, sceneId: string, history: SceneHistory): SceneEdit | null {
  const original = project.scenes.find((scene) => scene.id === sceneId);
  if (!original) return null;
  const ids = new Set(flattenSourceNodes(original.sources).map((source) => source.id));
  return {
    sceneId, original, history,
    hotkeys: Object.fromEntries(Object.entries(project.sourceVisibilityHotkeys).filter(([id]) => ids.has(id))),
  };
}

/**
 * The project without the edit. Mixer and playback state stay live, so they come from the draft. Returns `previous`
 * when nothing outside the edit changed: Program rebuilds for every new project object.
 */
export function committedProject(project: StreamProject, edit: SceneEdit, previous: StreamProject): StreamProject {
  const { original } = edit;
  // A source deleted in the draft is still in Program, at the level it was last given.
  const live = new Map([...sourcesById(previous.scenes), ...sourcesById(project.scenes)]);
  const synced = original && { ...original, sources: original.sources.map((source) => withCurrentLiveFields(source, live)) };
  const before = previous.scenes.find((scene) => scene.id === edit.sceneId);
  const committed = synced && before && equal(synced, before) ? before : synced;
  const hotkeys = { ...project.sourceVisibilityHotkeys, ...edit.hotkeys };
  const next: StreamProject = {
    ...project,
    activeSceneId: project.liveSceneId,
    scenes: project.scenes.flatMap((scene) => scene.id !== edit.sceneId ? [scene] : committed ? [committed] : []),
    sourceVisibilityHotkeys: equal(hotkeys, previous.sourceVisibilityHotkeys) ? previous.sourceVisibilityHotkeys : hotkeys,
  };
  const sameScenes = next.scenes.length === previous.scenes.length && next.scenes.every((scene, index) => scene === previous.scenes[index]);
  if (sameScenes) next.scenes = previous.scenes;
  const keys = new Set([...Object.keys(next), ...Object.keys(previous)]) as Set<keyof StreamProject>;
  return [...keys].every((key) => next[key] === previous[key]) ? previous : next;
}

/** The project with the edit in place. A new scene joins the open playlist. */
export function savedProject(project: StreamProject, edit: SceneEdit): StreamProject {
  const saved = { ...project, activeSceneId: project.liveSceneId };
  return edit.original ? saved : projectWithSceneAdded(saved, edit.sceneId);
}

/** Whether there is something to save. */
export function sceneEditChanged(project: StreamProject, { sceneId, original }: SceneEdit): boolean {
  const draft = project.scenes.find((scene) => scene.id === sceneId);
  if (!draft) return false;
  return original ? sceneHistoryChange({ scenes: [original] }, { scenes: [draft] }) : draft.sources.length > 0;
}
