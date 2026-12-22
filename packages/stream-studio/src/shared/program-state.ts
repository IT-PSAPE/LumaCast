import { flattenSourceNodes } from '@lumacast/stream-model';
import type { StreamOutputConfiguration, StreamProject, StreamScene, StreamSource } from '@lumacast/stream-model';

/** Volatile on-air configuration, intentionally separate from persisted draft state. */
export interface ProgramSnapshot {
  sceneId: string;
  /** Root scene and every scene reachable through a scene-source reference. */
  scenes: StreamScene[];
  output: StreamOutputConfiguration;
}

function reachableScenes(scenes: readonly StreamScene[], rootSceneId: string): StreamScene[] {
  const byId = new Map(scenes.map((scene) => [scene.id, scene]));
  const result: StreamScene[] = [];
  const visited = new Set<string>();
  const visit = (sceneId: string) => {
    if (visited.has(sceneId)) return;
    visited.add(sceneId);
    const scene = byId.get(sceneId);
    if (!scene) return;
    result.push(scene);
    for (const source of flattenSourceNodes(scene.sources)) {
      if (source.kind === 'scene' && source.referencedSceneId) visit(source.referencedSceneId);
    }
  };
  visit(rootSceneId);
  return result;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function createProgramSnapshot(project: StreamProject, sceneId = project.liveSceneId): ProgramSnapshot | null {
  if (!project.scenes.some((scene) => scene.id === sceneId)) return null;
  return {
    sceneId,
    scenes: clone(reachableScenes(project.scenes, sceneId)),
    output: clone(project.output),
  };
}

/** What the mixer sets. A fader acts on what is heard now, so these are never held back for a Transition. */
export const MIXER_FIELDS = ['volume', 'muted', 'balance', 'audioMonitoring', 'audioTracks'] as const satisfies readonly (keyof StreamSource)[];

/**
 * Carries the draft's mixer settings onto the same sources in Program. Returns the snapshot it was given when nothing
 * differs, so an edit that leaves the mixer alone does not rebuild the on-air graph.
 */
export function withDraftMixer(snapshot: ProgramSnapshot, project: StreamProject): ProgramSnapshot {
  const drafts = new Map(project.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)).map((source) => [source.id, source]));
  let changed = false;
  const mix = (source: StreamSource): StreamSource => {
    const draft = drafts.get(source.id);
    const children = source.children?.map(mix);
    const childrenChanged = children?.some((child, index) => child !== source.children![index]) ?? false;
    const differs = draft !== undefined && MIXER_FIELDS.some((field) => stableSerialize(draft[field]) !== stableSerialize(source[field]));
    if (!differs && !childrenChanged) return source;
    changed = true;
    return {
      ...source,
      ...(childrenChanged ? { children } : {}),
      ...(differs ? Object.fromEntries(MIXER_FIELDS.map((field) => [field, clone(draft[field])])) : {}),
    };
  };
  const scenes = snapshot.scenes.map((scene) => ({ ...scene, sources: scene.sources.map(mix) }));
  return changed ? { ...snapshot, scenes } : snapshot;
}

/** Video dimensions and frame rate are committed with the Program canvas. */
const PROGRAM_VIDEO_FIELDS = ['baseWidth', 'baseHeight', 'width', 'height', 'frameRate'] as const satisfies readonly (keyof StreamOutputConfiguration)[];

/** Encoder and recording settings apply to new outputs without a scene transition. */
export function withDraftEncoding(snapshot: ProgramSnapshot, output: StreamOutputConfiguration): ProgramSnapshot {
  const next = { ...output };
  for (const field of PROGRAM_VIDEO_FIELDS) next[field] = snapshot.output[field];
  return stableSerialize(next) === stableSerialize(snapshot.output)
    ? snapshot
    : { ...snapshot, output: clone(next) };
}

/** Builds a renderable project view without writing Program state into the draft. */
export function programSnapshotToProject(project: StreamProject, snapshot: ProgramSnapshot): StreamProject {
  return {
    ...project,
    output: snapshot.output,
    scenes: snapshot.scenes,
    activeSceneId: snapshot.sceneId,
    liveSceneId: snapshot.sceneId,
  };
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/**
 * Compares only the target scene's referenced graph and committed video settings. A
 * changed reachable config enables a same-scene Transition; unrelated scenes
 * in the collection do not.
 */
export function programConfigurationMatches(
  project: StreamProject,
  snapshot: ProgramSnapshot,
  sceneId = snapshot.sceneId,
): boolean {
  const draftGraph = reachableScenes(project.scenes, sceneId);
  return PROGRAM_VIDEO_FIELDS.every((field) => project.output[field] === snapshot.output[field])
    && stableSerialize(draftGraph) === stableSerialize(snapshot.scenes);
}
