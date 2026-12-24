// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamAPI, type StreamProject, type StreamSource } from '@lumacast/stream-model';
import { useProgram } from '../../../packages/stream-studio/src/features/scenes/use-program';
import { useScenes } from '../../../packages/stream-studio/src/features/scenes/use-scenes';
import { useWorkspace } from '../../../packages/stream-studio/src/features/workspace/use-workspace';
import { dialogBlocks } from '../../../packages/stream-studio/src/features/hotkeys/use-window-shortcuts';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';

afterEach(() => { cleanup(); document.body.replaceChildren(); });

async function setup(studioMode = false) {
  const base = createDefaultProject();
  const title = createSource('text', base.output, 'Title', { id: 'title' });
  const project: StreamProject = {
    ...base, studioMode, activeSceneId: 'air', liveSceneId: 'air', sourceVisibilityHotkeys: { title: 'Control+F9' },
    scenes: [{ id: 'air', name: 'On air', sources: [title] }, { id: 'next', name: 'Next', sources: [] }],
    playlists: [{ id: 'one', name: 'One', sceneIds: ['air', 'next'] }], activePlaylistId: 'one',
  };
  const saveProject = vi.fn(async (_collection: string, _profile: string, _project: StreamProject) => undefined);
  const api = {
    loadProject: async () => ({ project, activeCollectionId: 'c', activeProfileId: 'p', collections: [], profiles: [] }), saveProject,
  } as unknown as StreamAPI;
  const setActionError = vi.fn();
  const params = { api, setActionError, working: false, setWorking: vi.fn(), isOutputActive: () => false, onWorkspaceChanging: vi.fn() };
  const hook = renderHook(() => {
    const workspace = useWorkspace(params);
    const program = useProgram({ project: workspace.committedProject, workspaceKey: 'c:p' });
    const scenes = useScenes({
      project: workspace.project, sceneEditing: workspace.sceneEdit !== null, setProjectValue: workspace.setProjectValue, setActionError,
      working: false, setWorking: vi.fn(), selectSource: vi.fn(), sceneRuntimePort: { duplicateSceneRuntimes: vi.fn() },
      programSceneId: program.programSceneId, canTransition: program.canTransition, commitProgram: program.commitProgram, finishProgramTransition: program.finishOutgoingProgram,
    });
    return { workspace, program, scenes };
  });
  await waitFor(() => expect(hook.result.current.workspace.project).not.toBeNull());
  const update = (change: (source: StreamSource) => StreamSource) => hook.result.current.workspace.setProjectValue((current) => ({
    ...current, scenes: current.scenes.map((scene) => scene.id !== 'air' ? scene : { ...scene, sources: scene.sources.map(change) }),
  }));
  const onAir = () => hook.result.current.program.programScene!;
  return { ...hook, project, api, saveProject, setActionError, update, onAir };
}

it('keeps an edit of the scene on air out of Program and the saved file until it is saved', async () => {
  const { result, update, onAir, saveProject, project } = await setup();
  act(() => { result.current.workspace.beginSceneEdit('air'); });
  const before = result.current.program.programProject;
  expect(result.current.workspace.sceneEdit).toEqual({ sceneId: 'air', isNew: false, changed: false });
  act(() => update((source) => ({ ...source, text: 'Draft' })));
  expect(result.current.workspace.project!.scenes[0]!.sources[0]!.text).toBe('Draft');
  expect(result.current.workspace.sceneEdit!.changed).toBe(true);
  // The same object: a new one would rebuild the on-air graph with every step of a drag.
  expect(result.current.program.programProject).toBe(before);
  expect(result.current.workspace.committedProject).toBe(project);
  expect(result.current.workspace.undoLabel).toBe('Undo edit sources');
  act(() => result.current.workspace.saveSceneEdit());
  expect(onAir().sources[0]!.text).toBe('Draft');
  expect(result.current.workspace.sceneEdit).toBeNull();
  expect(result.current.workspace.undoLabel).toBe('Undo edit scene');
  await waitFor(() => expect(saveProject).toHaveBeenCalled(), { timeout: 3000 });
  expect(saveProject.mock.calls.every((call) => JSON.stringify(call[2]).includes('Draft'))).toBe(true);
});

it('puts back the scene, its global shortcuts and nothing else on cancel', async () => {
  const { result, update, onAir } = await setup();
  act(() => { result.current.workspace.beginSceneEdit('air'); });
  act(() => update((source) => ({ ...source, volume: 0.25 })));
  expect(result.current.workspace.sceneEdit!.changed).toBe(false);
  expect(onAir().sources[0]!.volume).toBe(0.25);
  act(() => result.current.workspace.setProjectValue((current) => ({
    ...current, sourceVisibilityHotkeys: {}, scenes: current.scenes.map((scene) => ({ ...scene, sources: [] })),
  })));
  expect(onAir().sources).toHaveLength(1);
  act(() => result.current.workspace.cancelSceneEdit());
  const { project } = result.current.workspace;
  expect(project!.scenes[0]!.sources[0]).toMatchObject({ id: 'title', volume: 0.25 });
  expect(project!.sourceVisibilityHotkeys).toEqual({ title: 'Control+F9' });
  expect(result.current.workspace.undoAvailable).toBe(false);
});

it('undoes within the edit, even of the scene on air', async () => {
  const { result, update, setActionError } = await setup();
  act(() => { result.current.workspace.beginSceneEdit('air'); });
  act(() => update((source) => ({ ...source, text: 'Draft' })));
  act(() => result.current.workspace.undoSceneEdit());
  expect(result.current.workspace.sceneEdit!.changed).toBe(false);
  expect(result.current.workspace.redoAvailable).toBe(true);
  act(() => result.current.workspace.redoSceneEdit());
  expect(result.current.workspace.project!.scenes[0]!.sources[0]!.text).toBe('Draft');
  expect(setActionError).not.toHaveBeenCalledWith(expect.stringMatching(/Program/));
});

it('adds a new scene to the open playlist when saved, off air, and leaves nothing behind when cancelled', async () => {
  const { result, project, onAir } = await setup();
  act(() => { result.current.workspace.beginNewScene(); });
  const { sceneId } = result.current.workspace.sceneEdit!;
  expect(result.current.workspace.sceneEdit).toMatchObject({ isNew: true, changed: false });
  expect(result.current.workspace.committedProject).toBe(project);
  act(() => result.current.workspace.cancelSceneEdit());
  expect(result.current.workspace.project).toBe(project);

  act(() => { result.current.workspace.beginNewScene(); });
  const added = result.current.workspace.sceneEdit!.sceneId;
  expect(added).not.toBe(sceneId);
  act(() => result.current.workspace.setProjectValue((current) => ({
    ...current, scenes: current.scenes.map((scene) => scene.id === added ? { ...scene, sources: [createSource('color', current.output, 'Blue')] } : scene),
  })));
  act(() => result.current.workspace.saveSceneEdit());
  const saved = result.current.workspace.project!;
  expect(saved.scenes.at(-1)).toMatchObject({ id: added, name: 'Scene 3' });
  expect(saved.playlists![0]!.sceneIds).toContain(added);
  expect([saved.activeSceneId, onAir().id]).toEqual(['air', 'air']);
});

it('lets another scene go on air during the edit, and the edited one only as it was', async () => {
  const { result, update, onAir } = await setup();
  act(() => { result.current.workspace.beginSceneEdit('air'); });
  act(() => update((source) => ({ ...source, text: 'Draft' })));
  act(() => result.current.scenes.chooseScene('next'));
  expect(onAir().id).toBe('next');
  expect(result.current.workspace.project!.activeSceneId).toBe('air');
  act(() => result.current.scenes.finishTransition());
  act(() => result.current.scenes.chooseScene('air'));
  expect(onAir().sources[0]!.text).not.toBe('Draft');
  act(() => result.current.workspace.cancelSceneEdit());
  expect(result.current.workspace.project!.activeSceneId).toBe('air');
});

it('applies what is not part of the edit to Program at once', async () => {
  const { result, update, onAir } = await setup();
  act(() => { result.current.workspace.beginSceneEdit('air'); });
  act(() => update((source) => ({ ...source, text: 'Draft' })));
  act(() => result.current.workspace.runOutsideSceneEdit(() => update((source) => ({ ...source, visible: false }))));
  expect(onAir().sources[0]).toMatchObject({ visible: false });
  expect(onAir().sources[0]!.text).not.toBe('Draft');
  expect(result.current.workspace.project!.scenes[0]!.sources[0]).toMatchObject({ visible: false, text: 'Draft' });
});

it('refuses Studio mode and a profile change during the edit, and has no edit of its own in Studio mode', async () => {
  const { result, setActionError } = await setup();
  act(() => { result.current.workspace.beginSceneEdit('next'); });
  act(() => result.current.scenes.toggleStudioMode());
  expect(result.current.workspace.project!.studioMode).toBe(false);
  await act(() => result.current.workspace.activateProfile('other'));
  expect(setActionError).toHaveBeenLastCalledWith(expect.stringContaining('Save or cancel the scene edit'));
  const studio = await setup(true);
  act(() => { expect(studio.result.current.workspace.beginSceneEdit('next')).toBe(false); });
});

it('leaves the source keys to the scene editor, but not to a dialog over it', () => {
  document.body.innerHTML = '<button id="page"></button><div role="dialog"><div data-scene-editor><div id="canvas"></div></div><button id="cancel"></button></div>';
  const at = (id: string) => document.getElementById(id);
  expect(dialogBlocks(at('canvas'))).toBe(false);
  expect(dialogBlocks(at('cancel'))).toBe(true);
  expect(dialogBlocks(at('page'))).toBe(true);
  const confirm = document.createElement('div');
  confirm.setAttribute('role', 'alertdialog');
  document.body.append(confirm);
  expect(dialogBlocks(at('canvas'))).toBe(true);
});
