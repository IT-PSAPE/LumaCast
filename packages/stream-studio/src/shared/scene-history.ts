import { flattenSourceNodes, type SourceKind, type StreamPlaylist, type StreamProject, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { createProgramSnapshot } from './program-state';

export interface SceneEditorState {
  scenes: StreamScene[];
  playlists?: StreamPlaylist[];
}

export interface SceneHistoryOptions {
  historyLabel?: string;
  /** A unique key for one drag or held key. Adjacent edits with the same key form one action. */
  historyGroup?: string;
  /** The edit puts back what was there before its group, so the group leaves nothing to undo. */
  historyReverted?: boolean;
}

export function sceneEditorState(project: Pick<StreamProject, 'scenes' | 'playlists'>): SceneEditorState {
  return { scenes: project.scenes, playlists: project.playlists };
}

function copyState(state: SceneEditorState): SceneEditorState {
  return structuredClone(state);
}

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

const LIVE_SOURCE_FIELDS = ['volume', 'muted', 'balance', 'audioMonitoring', 'audioTracks', 'slideIndex', 'slideshowPlaybackId'] as const;
const MIXER_FIELDS = ['volume', 'muted', 'balance', 'audioMonitoring', 'audioTracks'] as const;
const RESOURCE_FIELDS = [
  'url', 'captureId', 'captureResourceId', 'captureTarget', 'captureBindingId', 'deviceId',
  'audioDeviceId', 'applicationPath', 'captureAudioApplicationPath', 'ndiUrlAddress', 'ndiSourceName',
  'assetId', 'assetExtension', 'hostFeedId', 'slideshowImages', 'presentationSlides',
] as const;

/** Sources that begin to play when they are shown. */
const PLAYING_KINDS: readonly SourceKind[] = ['browser', 'online-video', 'media', 'slideshow', 'presentation'];

export function sourcesById(scenes: StreamScene[]): Map<string, StreamSource> {
  return new Map(scenes.flatMap((scene) => flattenSourceNodes(scene.sources)).map((source) => [source.id, source]));
}

/** Live mixer and playback state never belong to scene history. */
export function withCurrentLiveFields(source: StreamSource, current: Map<string, StreamSource>): StreamSource {
  const existing = current.get(source.id);
  const next = { ...source };
  if (source.children) next.children = source.children.map((child) => withCurrentLiveFields(child, current));
  if (existing) {
    for (const field of LIVE_SOURCE_FIELDS) {
      if (Object.hasOwn(existing, field)) Object.assign(next, { [field]: existing[field] });
      else delete next[field];
    }
  }
  return next;
}

/** Keep selection, live routing and all hotkey settings from the current project. */
export function applySceneEditorState(project: StreamProject, state: SceneEditorState): StreamProject {
  const current = sourcesById(project.scenes);
  const scenes = state.scenes.map((scene) => ({
    ...scene, sources: scene.sources.map((source) => withCurrentLiveFields(source, current)),
  }));
  const activeSceneId = scenes.some((scene) => scene.id === project.activeSceneId)
    ? project.activeSceneId : scenes[0]!.id;
  const activePlaylistId = state.playlists?.some((playlist) => playlist.id === project.activePlaylistId)
    ? project.activePlaylistId : state.playlists?.[0]?.id;
  return { ...project, scenes, activeSceneId, playlists: state.playlists, activePlaylistId };
}

/** Reject history operations that could change the on-air graph or operate live resources. */
export function sceneHistoryBlockReason(current: StreamProject, next: StreamProject, program: StreamProject | null): string | null {
  if (!next.scenes.length || !next.scenes.some((scene) => scene.id === next.liveSceneId)) return 'This action would change Program.';
  const before = sourcesById(current.scenes);
  const after = sourcesById(next.scenes);
  for (const sceneId of Object.keys(current.sceneSwitchHotkeys)) {
    if (!next.scenes.some((scene) => scene.id === sceneId)) return 'This action would change a system hotkey.';
  }
  for (const sourceId of Object.keys(current.sourceVisibilityHotkeys)) {
    if (!after.has(sourceId)) return 'This action would change a system hotkey.';
  }
  for (const [id, source] of after) {
    const previous = before.get(id);
    if (!previous) {
      if (RESOURCE_FIELDS.some((field) => source[field] !== undefined)
        || (source.visible && PLAYING_KINDS.includes(source.kind))) {
        return 'This action could restore credentials or start playback.';
      }
      continue;
    }
    if (RESOURCE_FIELDS.some((field) => !equal(source[field], previous[field]))) {
      return 'This action could restore credentials or change a resource.';
    }
    if (source.visible && !previous.visible && PLAYING_KINDS.includes(source.kind)) {
      return 'This action could start playback.';
    }
    if (source.restartPlaybackWhenActive !== previous.restartPlaybackWhenActive
      || source.slideshowAutoAdvance !== previous.slideshowAutoAdvance) return 'This action could change playback.';
  }
  if (!current.studioMode) {
    if (!equal(createProgramSnapshot(current), createProgramSnapshot(next))) return 'This action would change Program.';
  } else if (program) {
    // Studio Mode retains a separate Program graph. Mixer fields follow the draft
    // for matching source IDs, even when the source is outside the active scene.
    for (const [id, onAir] of sourcesById(program.scenes)) {
      const previous = before.get(id) ?? onAir;
      const following = after.get(id) ?? onAir;
      if (MIXER_FIELDS.some((field) => !equal(previous[field], following[field]))) return 'This action would change Program.';
    }
  }
  return null;
}

/** Ignore live fields when deciding whether an edit belongs in history. */
export function sceneHistoryChange(previous: SceneEditorState, next: SceneEditorState): boolean {
  if (previous.scenes === next.scenes && previous.playlists === next.playlists) return false;
  const strip = (source: StreamSource): StreamSource => {
    const next = { ...source };
    for (const field of LIVE_SOURCE_FIELDS) Reflect.deleteProperty(next, field);
    if (source.children) next.children = source.children.map(strip);
    return next;
  };
  const editable = (scene: StreamScene) => ({ ...scene, sources: scene.sources.map(strip) });
  return previous.scenes.length !== next.scenes.length
    || previous.scenes.some((scene, index) => scene !== next.scenes[index] && !equal(editable(scene), editable(next.scenes[index]!)))
    || !equal(previous.playlists, next.playlists);
}

export function describeSceneEdit(previous: SceneEditorState, next: SceneEditorState): string {
  if (previous.scenes.length < next.scenes.length) return 'add scene';
  if (previous.scenes.length > next.scenes.length) return 'delete scene';
  if (previous.playlists?.length !== next.playlists?.length) return 'edit playlists';
  const oldPlaylists = new Map(previous.playlists?.map((playlist) => [playlist.id, playlist]));
  for (const playlist of next.playlists ?? []) {
    const old = oldPlaylists.get(playlist.id);
    if (old && old.name !== playlist.name) return 'rename playlist';
  }
  const oldScenes = new Map(previous.scenes.map((scene) => [scene.id, scene]));
  for (const scene of next.scenes) {
    const old = oldScenes.get(scene.id);
    if (old && old.name !== scene.name) return 'rename scene';
  }
  const oldSources = sourcesById(previous.scenes);
  const newSources = sourcesById(next.scenes);
  if (newSources.size > oldSources.size) return 'add source';
  if (newSources.size < oldSources.size) return 'delete source';
  for (const [id, source] of newSources) {
    const old = oldSources.get(id);
    if (!old) continue;
    if (old.name !== source.name) return 'rename source';
    if (!equal(old.transform, source.transform)) return 'transform source';
  }
  return !equal(previous.playlists, next.playlists) ? 'edit playlist' : 'edit sources';
}

interface HistoryEntry {
  state: SceneEditorState;
  label: string;
  group?: string;
}

export class SceneHistory {
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];

  constructor(private readonly capacity = 100) {}

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  get undoLabel(): string | null { return this.undoStack.at(-1)?.label ?? null; }
  get redoLabel(): string | null { return this.redoStack.at(-1)?.label ?? null; }

  record(previous: SceneEditorState, label: string, group?: string, reverted = false): void {
    const latest = this.undoStack.at(-1);
    if (!group || latest?.group !== group) {
      this.undoStack.push({ state: copyState(previous), label, group });
      if (this.undoStack.length > this.capacity) this.undoStack.shift();
    } else if (reverted) this.undoStack.pop();
    else latest.label = label;
    this.redoStack.length = 0;
  }

  peekUndo(): SceneEditorState | null { return this.undoStack.at(-1)?.state ?? null; }
  peekRedo(): SceneEditorState | null { return this.redoStack.at(-1)?.state ?? null; }

  undo(current: SceneEditorState): SceneEditorState | null {
    const previous = this.undoStack.pop();
    if (!previous) return null;
    this.redoStack.push({ state: copyState(current), label: previous.label });
    return copyState(previous.state);
  }

  redo(current: SceneEditorState): SceneEditorState | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push({ state: copyState(current), label: next.label });
    return copyState(next.state);
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
