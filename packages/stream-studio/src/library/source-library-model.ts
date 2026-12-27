import { flattenSourceLeaves, isCaptureResource, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { getOriginSourceId } from '../source/source-runtime';

export type SourceGroupId = 'cameras' | 'outputs' | 'ndi' | 'media' | 'audio' | 'other';

/** The library's groups, in the order they are listed. */
export const SOURCE_GROUPS: ReadonlyArray<{ id: SourceGroupId; label: string }> = [
  { id: 'cameras', label: 'Cameras' },
  { id: 'outputs', label: 'Outputs' },
  { id: 'ndi', label: 'NDI' },
  { id: 'media', label: 'Media and graphics' },
  { id: 'audio', label: 'Audio' },
  { id: 'other', label: 'Other' },
];

/** One source of the library: a representative placement, and the scene it sits in. */
export interface LibrarySource {
  /** Identifies the source across scenes: every placement of one camera or file shares it. */
  key: string;
  source: StreamSource;
  sceneId: string;
  sceneName: string;
  sourceIdsByScene: Map<string, string[]>;
}

export interface LibrarySourceGroup {
  id: SourceGroupId;
  label: string;
  entries: LibrarySource[];
}

export function sourceGroupOf(source: StreamSource): SourceGroupId {
  switch (source.kind) {
    case 'camera': return 'cameras';
    case 'ndi': return 'ndi';
    case 'host-feed': return 'outputs';
    case 'image': case 'slideshow': case 'presentation': case 'text': case 'color': case 'browser': case 'online-video': return 'media';
    case 'media': return source.mediaKind === 'audio' ? 'audio' : 'media';
    case 'microphone': case 'desktop-audio': case 'application-audio': return 'audio';
    default: return 'other';
  }
}

/** What makes two placements the same source: the same capture input, file or video link, else the same kind and name. */
export function librarySourceKey(source: StreamSource): string {
  if (isCaptureResource(source.kind)) return `capture:${source.captureResourceId ?? getOriginSourceId(source)}`;
  if ((source.kind === 'media' || source.kind === 'image') && source.assetId) return `asset:${source.assetId}`;
  if (source.kind === 'online-video') return `online-video:${source.url}`;
  return `${source.kind}:${source.name}`;
}

/** Every source used by any scene, once each (groups opened, scene references left out), in scene order. */
export function collectLibrarySources(scenes: readonly StreamScene[]): LibrarySource[] {
  const entries = new Map<string, LibrarySource>();
  for (const scene of scenes) {
    for (const source of flattenSourceLeaves(scene.sources)) {
      if (source.kind === 'scene' || source.kind === 'group') continue;
      const key = librarySourceKey(source);
      let entry = entries.get(key);
      if (!entry) {
        entry = { key, source, sceneId: scene.id, sceneName: scene.name, sourceIdsByScene: new Map() };
        entries.set(key, entry);
      }
      const ids = entry.sourceIdsByScene.get(scene.id) ?? [];
      ids.push(source.id);
      entry.sourceIdsByScene.set(scene.id, ids);
    }
  }
  return [...entries.values()];
}

/** The entries whose name contains `query` (ignoring case), grouped by kind. Empty groups are left out. */
export function groupLibrarySources(entries: readonly LibrarySource[], query = ''): LibrarySourceGroup[] {
  const needle = query.trim().toLowerCase();
  const matching = needle ? entries.filter(({ source }) => source.name.toLowerCase().includes(needle)) : entries;
  return SOURCE_GROUPS
    .map((group) => ({ ...group, entries: matching.filter(({ source }) => sourceGroupOf(source) === group.id) }))
    .filter((group) => group.entries.length > 0);
}

/** The placement of `entry`'s source inside `scene`, when the scene has one. */
export function findPlacementInScene(scene: StreamScene, entry: LibrarySource): StreamSource | null {
  return flattenSourceLeaves(scene.sources).find((source) => librarySourceKey(source) === entry.key) ?? null;
}
