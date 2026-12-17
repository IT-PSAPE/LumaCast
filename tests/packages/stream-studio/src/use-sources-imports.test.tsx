import { useRef, useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProject, flattenSourceNodes, type ImportedPresentation, type MediaAsset, type StreamAPI, type StreamProject, type StreamSource } from '@lumacast/stream-model';
import { useSources } from '../../../../packages/stream-studio/src/features/sources/use-sources';

afterEach(cleanup);

const image: MediaAsset = { id: 'image-1', kind: 'image', extension: 'png', name: 'Image' };
const video: MediaAsset = { id: 'video-1', kind: 'video', extension: 'mp4', name: 'Video' };
const presentation: ImportedPresentation = {
  name: 'Presentation', slides: [{ assetId: 'slide-1', assetExtension: 'png', name: 'Slide 1' }],
};
const slideshow: StreamSource = {
  id: 'slideshow-1', name: 'Slideshow', kind: 'slideshow', visible: true, muted: false, volume: 1,
  transform: { x: 0, y: 0, width: 1920, height: 1080 },
  slideshowImages: [{ assetId: 'original', assetExtension: 'png', name: 'Original' }],
};

function setup() {
  const api = {
    importMedia: vi.fn<StreamAPI['importMedia']>(),
    importSlideshowImages: vi.fn<StreamAPI['importSlideshowImages']>(),
    importPresentation: vi.fn<StreamAPI['importPresentation']>(),
  };
  const setActionError = vi.fn();
  const { result } = renderHook(() => {
    const [project, setProject] = useState<StreamProject>(() => {
      const initial = createDefaultProject();
      const first = { ...initial.scenes[0]!, id: 'scene-1', sources: [] };
      initial.scenes = [first, { ...first, id: 'scene-2', name: 'Second scene', sources: [] }];
      initial.activeSceneId = 'scene-1';
      initial.liveSceneId = 'scene-1';
      return initial;
    });
    const [workspaceKey, setWorkspaceKey] = useState('collection-a:profile-a');
    const [working, setWorking] = useState(false);
    const projectRef = useRef<StreamProject | null>(project);
    projectRef.current = project;
    const activeScene = project.scenes.find((scene) => scene.id === project.activeSceneId) ?? null;
    const sources = useSources({
      api: api as unknown as StreamAPI, project, projectRef, workspaceKey,
      allSources: activeScene ? flattenSourceNodes(activeScene.sources) : [], activeScene, liveScene: activeScene,
      setProjectValue: setProject, setActionError, working, setWorking,
      videoElements: useRef(new Map()), imageElements: useRef(new Map()), mediaElements: useRef(new Map()),
      runtimes: useRef(new Map()), mixer: useRef(null), applicationAudioInputs: useRef(new Map()),
      applicationAudioSessions: useRef(new Map()), attachRuntime: vi.fn(), stopRuntime: vi.fn(),
      startApplicationAudioRuntime: vi.fn(), startSystemAudioRuntime: vi.fn(), clearNoiseSuppressionPreference: vi.fn(),
    });
    return { project, setProject, setWorkspaceKey, sources, working };
  });
  return { result, api, setActionError };
}

describe('source picker imports', () => {
  it.each(['media', 'slideshow', 'presentation'] as const)('adds %s to the initiating scene after switching scenes', async (kind) => {
    const { result, api } = setup();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    api.importMedia.mockImplementation(async () => { await gate; return video; });
    api.importSlideshowImages.mockImplementation(async () => { await gate; return [image]; });
    api.importPresentation.mockImplementation(async () => { await gate; return presentation; });
    let pending!: Promise<void>;
    act(() => {
      const sources = result.current.sources;
      pending = kind === 'media' ? sources.addMedia('video') : kind === 'slideshow' ? sources.addSlideshow() : sources.addPresentation();
    });
    expect(result.current.working).toBe(true);
    act(() => result.current.setProject((project) => ({ ...project, activeSceneId: 'scene-2' })));
    await act(async () => { finish(); await pending; });
    expect(result.current.project.scenes[0]!.sources).toMatchObject([{ kind: kind === 'media' ? 'media' : kind }]);
    expect(result.current.project.scenes[1]!.sources).toEqual([]);
    expect(result.current.sources.selectedSourceId).toBeNull();
    expect(result.current.working).toBe(false);
  });

  it.each([
    ['media', 'workspace'], ['slideshow', 'workspace'], ['presentation', 'workspace'],
    ['media', 'scene'], ['slideshow', 'scene'], ['presentation', 'scene'],
  ] as const)('does not add %s after the target %s is lost', async (kind, loss) => {
    const { result, api, setActionError } = setup();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    api.importMedia.mockImplementation(async () => { await gate; return video; });
    api.importSlideshowImages.mockImplementation(async () => { await gate; return [image]; });
    api.importPresentation.mockImplementation(async () => { await gate; return presentation; });
    let pending!: Promise<void>;
    act(() => {
      const sources = result.current.sources;
      pending = kind === 'media' ? sources.addMedia('video') : kind === 'slideshow' ? sources.addSlideshow() : sources.addPresentation();
    });
    act(() => {
      if (loss === 'workspace') result.current.setWorkspaceKey('collection-b:profile-b');
      else result.current.setProject((project) => ({ ...project, scenes: project.scenes.slice(1), activeSceneId: 'scene-2', liveSceneId: 'scene-2' }));
    });
    await act(async () => { finish(); await pending; });
    expect(result.current.project.scenes.every((scene) => scene.sources.length === 0)).toBe(true);
    expect(result.current.sources.selectedSourceId).toBeNull();
    expect(result.current.working).toBe(false);
    expect(setActionError).toHaveBeenLastCalledWith('Imported files were not added because the workspace or target scene changed.');
  });

  it('selects media in the initiating scene when it remains active', async () => {
    const { result, api } = setup();
    api.importMedia.mockResolvedValue(video);
    await act(async () => { await result.current.sources.addMedia('video'); });
    const source = result.current.project.scenes[0]!.sources[0]!;
    expect(source).toMatchObject({ kind: 'media', assetId: video.id });
    expect(result.current.sources.selectedSourceId).toBe(source.id);
    expect(api.importMedia).toHaveBeenCalledWith('video');
  });

  it('leaves the scene unchanged on cancellation and reports import errors', async () => {
    const { result, api, setActionError } = setup();
    api.importMedia.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Import failed'));
    await act(async () => { await result.current.sources.addMedia('video'); });
    expect(result.current.project.scenes[0]!.sources).toEqual([]);
    await act(async () => { await result.current.sources.addMedia('video'); });
    expect(result.current.project.scenes[0]!.sources).toEqual([]);
    expect(result.current.working).toBe(false);
    expect(setActionError).toHaveBeenLastCalledWith('Could not import video: Import failed');
  });

  it.each(['scene switch', 'workspace switch', 'source removed', 'source moved'] as const)('keeps appended images bound to their slideshow after %s', async (change) => {
    const { result, api, setActionError } = setup();
    act(() => result.current.setProject((project) => ({
      ...project, scenes: project.scenes.map((scene) => scene.id === 'scene-1' ? { ...scene, sources: [slideshow] } : scene),
    })));
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    api.importSlideshowImages.mockImplementation(async () => { await gate; return [image]; });
    let pending!: Promise<void>;
    act(() => { pending = result.current.sources.addSlideshowImage(slideshow.id); });
    act(() => {
      if (change === 'workspace switch') result.current.setWorkspaceKey('collection-b:profile-b');
      else result.current.setProject((project) => ({
        ...project,
        activeSceneId: 'scene-2',
        scenes: project.scenes.map((scene) => scene.id === 'scene-1' && change !== 'scene switch' ? { ...scene, sources: [] }
          : scene.id === 'scene-2' && change === 'source moved' ? { ...scene, sources: [slideshow] } : scene),
      }));
    });
    await act(async () => { finish(); await pending; });
    const sources = result.current.project.scenes.flatMap((scene) => scene.sources);
    if (change === 'scene switch') {
      expect(sources[0]!.slideshowImages).toEqual([...slideshow.slideshowImages!, { assetId: image.id, assetExtension: image.extension, name: image.name }]);
    } else {
      expect(sources.every((source) => source.slideshowImages?.length === 1)).toBe(true);
      expect(setActionError).toHaveBeenLastCalledWith('Imported images were not added because the workspace or target slideshow changed.');
    }
    expect(result.current.working).toBe(false);
  });

  it('limits appended images to the capacity available when the picker returns', async () => {
    const { result, api, setActionError } = setup();
    act(() => result.current.setProject((project) => ({
      ...project, scenes: project.scenes.map((scene) => scene.id === 'scene-1' ? { ...scene, sources: [slideshow] } : scene),
    })));
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    api.importSlideshowImages.mockImplementation(async () => { await gate; return [image, { ...image, id: 'image-2' }]; });
    let pending!: Promise<void>;
    act(() => { pending = result.current.sources.addSlideshowImage(slideshow.id); });
    act(() => result.current.setProject((project) => ({
      ...project,
      scenes: project.scenes.map((scene) => scene.id === 'scene-1' ? {
        ...scene, sources: [{ ...slideshow, slideshowImages: Array.from({ length: 99 }, (_, index) => ({
          assetId: `existing-${index}`, assetExtension: 'png', name: `Image ${index}`,
        })) }],
      } : scene),
    })));
    await act(async () => { finish(); await pending; });
    const images = result.current.project.scenes[0]!.sources[0]!.slideshowImages!;
    expect(images).toHaveLength(100);
    expect(images[99]).toEqual({ assetId: image.id, assetExtension: image.extension, name: image.name });
    expect(setActionError).toHaveBeenLastCalledWith('Some images were not added because the slideshow can contain at most 100 images.');
  });
});
