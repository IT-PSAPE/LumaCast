import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { type StreamProject, type StreamSource, flattenSourceNodes } from '@lumacast/stream-model';

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await open(temporaryPath, 'wx');
    try {
      await handle.writeFile(JSON.stringify(value, null, 2), 'utf8');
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
