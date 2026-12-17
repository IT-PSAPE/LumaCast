import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { type StreamProject, type StreamSource, flattenSourceNodes } from '@lumacast/stream-model';
import { MAX_COLLECTION_INDEX_BYTES, MAX_PROFILE_INDEX_BYTES, MAX_PROJECT_BYTES, MAX_RECOVERY_PROJECT_BYTES } from './project-validation';

function prepareJson(value: unknown, limit: number, error: string): string {
  const json = JSON.stringify(value, null, 2);
  if (json === undefined || Buffer.byteLength(json, 'utf8') > limit) throw new Error(error);
  return json;
}

export function prepareProject(value: unknown): string {
  return prepareJson(value, MAX_PROJECT_BYTES, 'Stream project is too large to save (32 MiB maximum). Reduce the collection size and try again.');
}

export function prepareCollectionIndex(value: unknown): string {
  return prepareJson(value, MAX_COLLECTION_INDEX_BYTES, 'The scene-collection index is too large to save.');
}

export function prepareProfileIndex(value: unknown): string {
  return prepareJson(value, MAX_PROFILE_INDEX_BYTES, 'The profile index is too large to save.');
}

/** Read at most the stated limit, even if the file grows after stat(). */
export async function readBoundedFile(filePath: string, limit: number, tooLarge: string): Promise<Buffer> {
  const handle = await open(filePath, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error(tooLarge);
    const bytes = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) throw new Error('The Stream file changed while it was being read. Try again.');
      offset += result.bytesRead;
    }
    const extra = await handle.read(Buffer.allocUnsafe(1), 0, 1, offset);
    if (extra.bytesRead !== 0) throw new Error('The Stream file changed while it was being read. Try again.');
    return bytes;
  } finally {
    await handle.close();
  }
}

/** Preserve the original validated bytes when migrating an oversized legacy file. */
export function prepareLegacyProject(project: StreamProject, original: Buffer): string | Buffer {
  const json = JSON.stringify(project, null, 2);
  if (Buffer.byteLength(json, 'utf8') <= MAX_PROJECT_BYTES) return json;
  if (original.byteLength > MAX_RECOVERY_PROJECT_BYTES) throw new Error('Stream project exceeds the recovery limit.');
  return original;
}

/** Contents must be prepared and size-checked before starting a multi-file update. */
export async function writeJsonAtomic(filePath: string, contents: string | Buffer): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await open(temporaryPath, 'wx');
    try {
      await handle.writeFile(contents, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

export function duplicateProject(project: StreamProject): StreamProject {
  const sceneIds = new Map(project.scenes.map((scene) => [scene.id, crypto.randomUUID()]));
  const sourceIds = new Map(project.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)).map((source) => [source.id, crypto.randomUUID()]));
  const detachedCaptureIds = new Map<string, string>();
  const duplicateCaptureResourceId = (id: string) => {
    const existing = sourceIds.get(id) ?? detachedCaptureIds.get(id);
    if (existing) return existing;
    const next = crypto.randomUUID();
    detachedCaptureIds.set(id, next);
    return next;
  };
  const cloneSource = (source: StreamSource): StreamSource => ({
    ...source,
    id: sourceIds.get(source.id)!,
    ...(source.captureResourceId !== undefined ? { captureResourceId: duplicateCaptureResourceId(source.captureResourceId) } : {}),
    transform: { ...source.transform },
    ...(source.crop ? { crop: { ...source.crop } } : {}),
    ...(source.filters ? { filters: { ...source.filters } } : {}),
    ...(source.chromaKey ? { chromaKey: { ...source.chromaKey } } : {}),
    ...(source.audioFilters ? { audioFilters: { ...source.audioFilters } } : {}),
    ...(source.slideshowImages ? { slideshowImages: source.slideshowImages.map((image) => ({ ...image })) } : {}),
    ...(source.presentationSlides ? { presentationSlides: source.presentationSlides.map((image) => ({ ...image })) } : {}),
    ...(source.children ? { children: source.children.map(cloneSource) } : {}),
    ...(source.kind === 'scene' && source.referencedSceneId ? { referencedSceneId: sceneIds.get(source.referencedSceneId) ?? source.referencedSceneId } : {}),
    audioTracks: [...(source.audioTracks ?? [1])],
  });
  const scenes = project.scenes.map((scene) => ({
    ...scene,
    id: sceneIds.get(scene.id)!,
    sources: scene.sources.map(cloneSource),
  }));
  return {
    ...project,
    output: { ...project.output },
    hotkeys: { ...project.hotkeys },
    activeSceneId: sceneIds.get(project.activeSceneId)!,
    liveSceneId: sceneIds.get(project.liveSceneId)!,
    sceneSwitchHotkeys: Object.fromEntries(Object.entries(project.sceneSwitchHotkeys).map(([sceneId, accelerator]) => [sceneIds.get(sceneId) ?? sceneId, accelerator])),
    sourceVisibilityHotkeys: Object.fromEntries(Object.entries(project.sourceVisibilityHotkeys).map(([sourceId, accelerator]) => [sourceIds.get(sourceId) ?? sourceId, accelerator])),
    scenes,
    ...(project.playlists ? { playlists: project.playlists.map((playlist) => ({ ...playlist, sceneIds: playlist.sceneIds.flatMap((id) => sceneIds.get(id) ?? []) })) } : {}),
  };
}
