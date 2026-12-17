import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { useScenes, type UseScenesParams } from '../../../../packages/stream-studio/src/features/scenes/use-scenes';
import type { StreamProject, StreamSource } from '@lumacast/stream-model';

function makeSceneReference(id: string, referencedSceneId: string): StreamSource {
  return {
    id,
    name: id,
    kind: 'scene',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 1, height: 1 },
    referencedSceneId,
  };
}

function makeProject(overrides: Partial<StreamProject> = {}): StreamProject {
  return {
    version: 1,
    output: {} as StreamProject['output'],
    studioMode: true,
    activeSceneId: 'program',
    liveSceneId: 'program',
    hotkeys: {} as StreamProject['hotkeys'],
    sceneSwitchHotkeys: {},
    sourceVisibilityHotkeys: {},
    scenes: [
      { id: 'program', name: 'Program', sources: [] },
      { id: 'preview', name: 'Preview', sources: [] },
    ],
    ...overrides,
  };
}

function setup(initialProject = makeProject(), extraParams: Partial<UseScenesParams> = {}) {
  const selectSource = vi.fn();
  const duplicateSceneRuntimes = vi.fn().mockResolvedValue({ commit: vi.fn(), rollback: vi.fn() });
  const { result } = renderHook(() => {
    const [project, setProject] = useState<StreamProject | null>(initialProject);
    const scenes = useScenes({
      project,
      setProjectValue: (update) => setProject((current) => current ? update(current) : current),
      setActionError: vi.fn(),
      working: false,
      setWorking: vi.fn(),
      selectSource,
      sceneRuntimePort: { duplicateSceneRuntimes },
      ...extraParams,
    } satisfies UseScenesParams);
    return { project, scenes };
  });
  return { result, selectSource, duplicateSceneRuntimes };
}

describe('useScenes transition behavior', () => {
  it('swaps Preview and Program on a Fade and can take the outgoing scene back', () => {
    const { result, selectSource } = setup();

    act(() => result.current.scenes.chooseScene('preview'));
    expect(result.current.project?.activeSceneId).toBe('preview');
    expect(result.current.project?.liveSceneId).toBe('program');

    act(() => result.current.scenes.transitionScene());
    expect(result.current.project?.activeSceneId).toBe('program');
    expect(result.current.project?.liveSceneId).toBe('preview');
    expect(result.current.scenes.transition?.fromSceneId).toBe('program');
    expect(selectSource).toHaveBeenCalledTimes(2);

    act(() => result.current.scenes.transitionScene());
    expect(result.current.project?.liveSceneId).toBe('preview');
    act(() => result.current.scenes.finishTransition());
    act(() => result.current.scenes.transitionScene());
    expect(result.current.project?.activeSceneId).toBe('preview');
    expect(result.current.project?.liveSceneId).toBe('program');
  });

  it('does nothing when the active scene is already live', () => {
    const { result, selectSource } = setup(makeProject({ activeSceneId: 'program', liveSceneId: 'program' }));

    act(() => result.current.scenes.transitionScene());

    expect(result.current.project?.liveSceneId).toBe('program');
    expect(result.current.scenes.transition).toBeNull();
    expect(selectSource).not.toHaveBeenCalled();
  });

  it('transitions an explicit scene to program without requiring it to be active first', () => {
    const { result, selectSource } = setup();

    act(() => result.current.scenes.transitionToScene('preview'));

    expect(result.current.project?.activeSceneId).toBe('program');
    expect(result.current.project?.liveSceneId).toBe('preview');
    expect(result.current.scenes.transition).not.toBeNull();
    expect(selectSource).not.toHaveBeenCalled();
  });

  it('switches program immediately when the selected transition is Cut', () => {
    const { result } = setup();

    act(() => result.current.scenes.chooseScene('preview'));
    act(() => result.current.scenes.setTransitionType('Cut'));
    act(() => result.current.scenes.transitionScene());

    expect(result.current.project?.activeSceneId).toBe('program');
    expect(result.current.project?.liveSceneId).toBe('preview');
    expect(result.current.scenes.transition).toBeNull();
  });

  it('keeps the editor on the target outside Studio Mode', () => {
    const { result } = setup(makeProject({ studioMode: false }));

    act(() => result.current.scenes.transitionToScene('preview'));

    expect(result.current.project?.activeSceneId).toBe('preview');
    expect(result.current.project?.liveSceneId).toBe('preview');
  });

  it('retains the current draft if the outgoing Program scene was deleted', () => {
    const { result, selectSource } = setup(makeProject({ activeSceneId: 'preview', liveSceneId: 'preview', scenes: [
      { id: 'preview', name: 'Preview', sources: [] },
    ] }), { programSceneId: 'deleted' });

    act(() => result.current.scenes.transitionScene());

    expect(result.current.project?.activeSceneId).toBe('preview');
    expect(result.current.project?.liveSceneId).toBe('preview');
    expect(result.current.scenes.transition?.fromSceneId).toBe('deleted');
    expect(selectSource).not.toHaveBeenCalled();
  });

  it('commits a dirty same-scene Program configuration and retains its outgoing graph', () => {
    const commitProgram = vi.fn(() => true);
    const finishProgramTransition = vi.fn();
    const { result, selectSource } = setup(makeProject(), {
      programSceneId: 'program',
      canTransition: vi.fn(() => true),
      commitProgram,
      finishProgramTransition,
    });

    act(() => result.current.scenes.transitionScene('program'));

    expect(commitProgram).toHaveBeenCalledWith('program');
    expect(result.current.project?.liveSceneId).toBe('program');
    expect(result.current.scenes.transition?.fromSceneId).toBe('program');
    expect(finishProgramTransition).not.toHaveBeenCalled();
    expect(selectSource).not.toHaveBeenCalled();

    act(() => result.current.scenes.finishTransition());
    expect(finishProgramTransition).toHaveBeenCalledOnce();
  });

  it('releases the outgoing Program immediately for a Cut commit', () => {
    const commitProgram = vi.fn(() => true);
    const finishProgramTransition = vi.fn();
    const { result } = setup(makeProject(), { commitProgram, finishProgramTransition });

    act(() => result.current.scenes.setTransitionType('Cut'));
    act(() => result.current.scenes.transitionScene('preview'));

    expect(commitProgram).toHaveBeenCalledWith('preview');
    expect(result.current.scenes.transition).toBeNull();
    expect(finishProgramTransition).toHaveBeenCalledOnce();
  });

  it('keeps the Program fade alive when the active draft scene is deleted in Studio Mode', () => {
    const commitProgram = vi.fn(() => true);
    const finishProgramTransition = vi.fn();
    const { result } = setup(makeProject({ activeSceneId: 'preview' }), {
      programSceneId: 'program',
      canTransition: vi.fn(() => true),
      commitProgram,
      finishProgramTransition,
    });

    act(() => result.current.scenes.transitionScene('preview'));
    const inFlightTransition = result.current.scenes.transition;
    act(() => result.current.scenes.deleteScenes(['preview']));

    expect(result.current.scenes.transition).toBe(inFlightTransition);
    expect(result.current.project?.scenes.some((scene) => scene.id === 'preview')).toBe(false);
    expect(finishProgramTransition).not.toHaveBeenCalled();
  });

  it('does not toggle Studio Mode or release Program during an active fade', () => {
    const finishProgramTransition = vi.fn();
    const { result } = setup(makeProject(), {
      programSceneId: 'program',
      canTransition: vi.fn(() => true),
      commitProgram: vi.fn(() => true),
      finishProgramTransition,
    });

    act(() => result.current.scenes.transitionScene('preview'));
    expect(result.current.scenes.transition).not.toBeNull();
    act(() => result.current.scenes.toggleStudioMode());

    expect(result.current.project?.studioMode).toBe(true);
    expect(result.current.scenes.transition).not.toBeNull();
    expect(finishProgramTransition).not.toHaveBeenCalled();
  });
});

describe('useScenes collection mutations', () => {
  it('duplicates the explicitly targeted scene instead of the active scene', async () => {
    const { result } = setup();

    await act(async () => { await result.current.scenes.duplicateActiveScene('preview'); });

    const project = result.current.project;
    const duplicate = project?.scenes.find((scene) => scene.id === project.activeSceneId);
    expect(duplicate?.name).toBe('Preview Copy');
    expect(project?.liveSceneId).toBe('program');
  });

  it('delegates active runtime duplication through the capture capability', async () => {
    const source: StreamSource = {
      id: 'camera-1', name: 'Camera', kind: 'camera', visible: true, muted: false, volume: 1,
      transform: { x: 0, y: 0, width: 1, height: 1 },
    };
    const duplicateSceneRuntimes = vi.fn().mockResolvedValue({ commit: vi.fn(), rollback: vi.fn() });
    const { result } = setup(makeProject({
      scenes: [{ id: 'program', name: 'Program', sources: [source] }, { id: 'preview', name: 'Preview', sources: [] }],
    }), { sceneRuntimePort: { duplicateSceneRuntimes } });

    await act(async () => { await result.current.scenes.duplicateActiveScene('program'); });

    const duplicate = result.current.project?.scenes.find((scene) => scene.name === 'Program Copy');
    expect(duplicate).toBeDefined();
    expect(duplicateSceneRuntimes).toHaveBeenCalledWith([
      expect.objectContaining({ source, duplicate: expect.objectContaining({ name: 'Camera' }) }),
    ]);
  });

  it('rolls back duplicated runtimes if the scene commit flow fails', async () => {
    const lease = { commit: vi.fn(), rollback: vi.fn() };
    const setActionError = vi.fn();
    const selectSource = vi.fn(() => { throw new Error('selection failed'); });
    const { result } = setup(makeProject(), {
      sceneRuntimePort: { duplicateSceneRuntimes: vi.fn().mockResolvedValue(lease) },
      setActionError,
      selectSource,
    });

    await act(async () => { await result.current.scenes.duplicateActiveScene('program'); });

    expect(lease.commit).not.toHaveBeenCalled();
    expect(lease.rollback).toHaveBeenCalledOnce();
    expect(setActionError).toHaveBeenCalledWith(expect.stringContaining('selection failed'));
    expect(result.current.project?.scenes.map((scene) => scene.name)).toEqual(['Program', 'Preview']);
  });

  it('deletes a selected group in one project update and keeps active and live scene ids valid', () => {
    const project = makeProject({
      scenes: [
        { id: 'program', name: 'Program', sources: [] },
        { id: 'preview', name: 'Preview', sources: [] },
        { id: 'spare', name: 'Spare', sources: [] },
        { id: 'end-card', name: 'End card', sources: [makeSceneReference('preview-ref', 'preview'), makeSceneReference('spare-ref', 'spare')] },
      ],
      sceneSwitchHotkeys: { program: 'p', preview: 'v', spare: 's', 'end-card': 'e' },
      sourceVisibilityHotkeys: { 'preview-ref': 'shift+p', 'spare-ref': 'shift+s' },
    });
    const { result, selectSource } = setup(project);

    act(() => result.current.scenes.deleteScenes(['preview', 'spare']));

    expect(result.current.project?.scenes.map((scene) => scene.id)).toEqual(['program', 'end-card']);
    expect(result.current.project?.activeSceneId).toBe('program');
    expect(result.current.project?.liveSceneId).toBe('program');
    expect(result.current.project?.scenes.find((scene) => scene.id === 'end-card')?.sources).toEqual([]);
    expect(result.current.project?.sceneSwitchHotkeys).toEqual({ program: 'p', 'end-card': 'e' });
    expect(result.current.project?.sourceVisibilityHotkeys).toEqual({});
    expect(selectSource).not.toHaveBeenCalled();
  });

  it('keeps the active scene when every scene is requested for deletion', () => {
    const { result } = setup(makeProject({
      scenes: [
        { id: 'program', name: 'Program', sources: [] },
        { id: 'preview', name: 'Preview', sources: [] },
        { id: 'spare', name: 'Spare', sources: [] },
      ],
    }));

    act(() => result.current.scenes.deleteScenes(['program', 'preview', 'spare']));

    expect(result.current.project?.scenes.map((scene) => scene.id)).toEqual(['program']);
    expect(result.current.project?.activeSceneId).toBe('program');
    expect(result.current.project?.liveSceneId).toBe('program');
  });

  it('does not eagerly stop sources when their editable scene is deleted', () => {
    const { result, duplicateSceneRuntimes } = setup(makeProject({
      scenes: [
        { id: 'program', name: 'Program', sources: [] },
        { id: 'preview', name: 'Preview', sources: [makeSceneReference('source', 'program')] },
      ],
      activeSceneId: 'preview',
    }));

    act(() => result.current.scenes.deleteScenes(['preview']));

    expect(result.current.project?.scenes.map((scene) => scene.id)).toEqual(['program']);
    expect(duplicateSceneRuntimes).not.toHaveBeenCalled();
  });

  it('persists scene reorder by id while preserving scene objects and project fields', () => {
    const project = makeProject();
    const { result } = setup(project);

    act(() => result.current.scenes.reorderScenes(['preview', 'program']));

    expect(result.current.project?.scenes.map((scene) => scene.id)).toEqual(['preview', 'program']);
    expect(result.current.project?.scenes[0]).toBe(project.scenes[1]);
    expect(result.current.project?.activeSceneId).toBe('program');
    expect(result.current.project?.liveSceneId).toBe('program');
  });
});

describe('useScenes playlists', () => {
  const playlists = [{ id: 'p1', name: 'One', sceneIds: ['program'] }, { id: 'p2', name: 'Two', sceneIds: ['preview', 'program'] }];

  it('puts a new scene in the active playlist only', () => {
    const { result } = setup(makeProject({ playlists, activePlaylistId: 'p2' }));
    act(() => result.current.scenes.addScene());
    const added = result.current.project!.activeSceneId;
    expect(result.current.project?.playlists?.map((playlist) => playlist.sceneIds)).toEqual([['program'], ['preview', 'program', added]]);
  });

  it('puts a duplicate right after its original in the active playlist', async () => {
    const { result } = setup(makeProject({ playlists, activePlaylistId: 'p2' }));
    await act(async () => { await result.current.scenes.duplicateActiveScene('preview'); });
    const copy = result.current.project!.activeSceneId;
    expect(result.current.project?.playlists?.[1]?.sceneIds).toEqual(['preview', copy, 'program']);
  });

  it('removes a deleted scene from every playlist and keeps the playlists', () => {
    const { result } = setup(makeProject({ playlists, activePlaylistId: 'p2' }));
    act(() => result.current.scenes.deleteScenes(['preview']));
    expect(result.current.project?.playlists?.map((playlist) => playlist.sceneIds)).toEqual([['program'], ['program']]);
    act(() => result.current.scenes.addScene());
    act(() => result.current.scenes.deleteScenes(['program']));
    expect(result.current.project?.playlists).toHaveLength(2);
  });

  it('leaves a project without playlists without playlists', () => {
    const { result } = setup();
    act(() => result.current.scenes.addScene());
    expect(result.current.project && 'playlists' in result.current.project).toBe(false);
  });
});

