import { useRef, useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSources } from '../../../../apps/stream/renderer/features/sources/use-sources';
import { flattenSourceNodes } from '../../../../apps/stream/shared/source-tree';
import { createDefaultProject, type DroppedFileImportResult, type MediaAsset, type StreamAPI, type StreamProject } from '../../../../apps/stream/shared/desktop-api';

afterEach(cleanup);

function mediaAsset(id: string, name: string, kind: MediaAsset['kind'], extension: string): MediaAsset {
  return { id, name, kind, extension };
}

function setup(projectOverride?: StreamProject) {
  const api = { importDroppedFiles: vi.fn<StreamAPI['importDroppedFiles']>() };
  const setActionError = vi.fn();
  const { result } = renderHook(() => {
    const [project, setProject] = useState<StreamProject>(() => {
      const initial = projectOverride ?? createDefaultProject();
      initial.scenes[0]!.id = 'scene-1';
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
      api: api as unknown as StreamAPI,
      project,
      projectRef,
      workspaceKey,
      allSources: activeScene ? flattenSourceNodes(activeScene.sources) : [],
      activeScene,
      liveScene: activeScene,
      setProjectValue: (update) => setProject(update),
      setActionError,
      working,
      setWorking,
      videoElements: useRef(new Map()),
      imageElements: useRef(new Map()),
      mediaElements: useRef(new Map()),
      runtimes: useRef(new Map()),
      mixer: useRef(null),
      applicationAudioInputs: useRef(new Map()),
      applicationAudioSessions: useRef(new Map()),
      attachRuntime: vi.fn(),
      stopRuntime: vi.fn(),
      startApplicationAudioRuntime: vi.fn(),
      startSystemAudioRuntime: vi.fn(),
      clearNoiseSuppressionPreference: vi.fn(),
    });
    return { project, setProject, workspaceKey, setWorkspaceKey, sources, working };
  });
  return { result, api, setActionError };
}

const target = { sceneId: 'scene-1', workspaceKey: 'collection-a:profile-a' };
const droppedFile = (name: string) => new File(['file'], name);

describe('Stream dropped source creation', () => {
  it('creates one image source for one image and one ordered slideshow for multiple images in mixed batches', async () => {
    const { result, api } = setup();
    const image1 = mediaAsset('image-1', 'First', 'image', 'png');
    const video = mediaAsset('video-1', 'Clip', 'video', 'mkv');
    const image2 = mediaAsset('image-2', 'Second', 'image', 'jpg');
    const audio = mediaAsset('audio-1', 'Track', 'audio', 'wav');
    const presentation = { name: 'Show', slides: [{ assetId: 'slide-1', assetExtension: 'png', name: 'Slide 1' }] };
    const results: DroppedFileImportResult[] = [
      { kind: 'media', fileName: 'first.png', asset: image1 },
      { kind: 'media', fileName: 'clip.mkv', asset: video },
      { kind: 'media', fileName: 'second.jpg', asset: image2 },
      { kind: 'media', fileName: 'track.wav', asset: audio },
      { kind: 'presentation', fileName: 'show.pdf', presentation },
    ];
    api.importDroppedFiles.mockResolvedValue(results);

    await act(async () => { await result.current.sources.addDroppedFiles(results.map((entry) => droppedFile(entry.fileName)), target); });

    const sources = result.current.project.scenes[0]!.sources;
    expect(sources.map((source) => source.kind)).toEqual(['slideshow', 'media', 'media', 'presentation']);
    expect(sources[0]).toMatchObject({
      kind: 'slideshow',
      slideshowImages: [
        { assetId: 'image-1', assetExtension: 'png', name: 'First' },
        { assetId: 'image-2', assetExtension: 'jpg', name: 'Second' },
      ],
      slideshowIntervalSeconds: 5,
      slideshowLoop: true,
      slideshowAutoAdvance: false,
    });
    expect(sources[1]).toMatchObject({ kind: 'media', assetId: 'video-1', mediaKind: 'video', assetExtension: 'mkv', loop: false });
    expect(sources[2]).toMatchObject({ kind: 'media', assetId: 'audio-1', mediaKind: 'audio', transform: { width: 1, height: 1 } });
    expect(sources[3]).toMatchObject({ kind: 'presentation', name: 'Show', slideIndex: 0 });
    expect(result.current.sources.selectedSourceId).toBe(sources[3]!.id);
    expect(result.current.working).toBe(false);
  });

  it('keeps a single dropped image as an image source', async () => {
    const { result, api } = setup();
    const image = mediaAsset('image-1', 'Photo', 'image', 'png');
    api.importDroppedFiles.mockResolvedValue([{ kind: 'media', fileName: 'photo.png', asset: image }]);

    await act(async () => { await result.current.sources.addDroppedFiles([droppedFile('photo.png')], target); });

    expect(result.current.project.scenes[0]!.sources).toMatchObject([{ kind: 'image', assetId: 'image-1' }]);
  });

  it('attaches after import to the drop-time scene even if the active scene changed', async () => {
    const initial = createDefaultProject();
    const first = initial.scenes[0]!;
    first.id = 'scene-1';
    const second = { ...first, id: 'scene-2', name: 'Other Scene', sources: [] };
    initial.activeSceneId = 'scene-1';
    initial.liveSceneId = 'scene-1';
    initial.scenes = [first, second];
    const { result, api } = setup(initial);
    let finish!: (value: DroppedFileImportResult[]) => void;
    api.importDroppedFiles.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    let pending!: Promise<void>;
    act(() => { pending = result.current.sources.addDroppedFiles([droppedFile('photo.png')], target); });
    act(() => result.current.setProject((project) => ({ ...project, activeSceneId: 'scene-2' })));
    const image = mediaAsset('image-1', 'Photo', 'image', 'png');

    await act(async () => { finish([{ kind: 'media', fileName: 'photo.png', asset: image }]); await pending; });

    expect(result.current.project.scenes[0]!.sources).toMatchObject([{ kind: 'image', assetId: 'image-1' }]);
    expect(result.current.project.scenes[1]!.sources).toEqual([]);
    expect(result.current.sources.selectedSourceId).toBeNull();
  });

  it('does not attach imported assets after the collection/profile workspace changes', async () => {
    const { result, api, setActionError } = setup();
    let finish!: (value: DroppedFileImportResult[]) => void;
    api.importDroppedFiles.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    let pending!: Promise<void>;
    act(() => { pending = result.current.sources.addDroppedFiles([droppedFile('photo.png')], target); });
    act(() => result.current.setWorkspaceKey('collection-b:profile-b'));

    await act(async () => { finish([{ kind: 'media', fileName: 'photo.png', asset: mediaAsset('image-1', 'Photo', 'image', 'png') }]); await pending; });

    expect(result.current.project.scenes[0]!.sources).toEqual([]);
    expect(setActionError).toHaveBeenLastCalledWith('Dropped files were imported but not added because the workspace or target scene changed.');
  });

  it('reports per-file errors while still attaching successful files', async () => {
    const { result, api, setActionError } = setup();
    api.importDroppedFiles.mockResolvedValue([
      { kind: 'error', fileName: 'bad.txt', message: 'This file type is not supported.' },
      { kind: 'media', fileName: 'good.mp4', asset: mediaAsset('video-1', 'Good', 'video', 'mp4') },
    ]);

    await act(async () => { await result.current.sources.addDroppedFiles([droppedFile('bad.txt'), droppedFile('good.mp4')], target); });

    expect(result.current.project.scenes[0]!.sources).toMatchObject([{ kind: 'media', mediaKind: 'video', assetId: 'video-1' }]);
    expect(setActionError).toHaveBeenLastCalledWith('Some dropped files could not be imported: bad.txt: This file type is not supported.');
  });
});
