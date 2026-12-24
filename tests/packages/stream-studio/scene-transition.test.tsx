// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamProject } from '@lumacast/stream-model';
import { useProgram } from '../../../packages/stream-studio/src/features/scenes/use-program';
import { useScenes } from '../../../packages/stream-studio/src/features/scenes/use-scenes';

afterEach(cleanup);

function renderScenes(studioMode: boolean) {
  const base = createDefaultProject('darwin');
  const scenes = ['camera', 'slides', 'welcome'].map((id) => ({ id, name: id, sources: [] }));
  const initial: StreamProject = { ...base, studioMode, scenes, liveSceneId: 'camera', activeSceneId: studioMode ? 'slides' : 'camera' };
  return renderHook(() => {
    const [project, setProject] = useState(initial);
    const program = useProgram({ project, workspaceKey: 'show' });
    const actions = useScenes({
      project, setProjectValue: setProject, setActionError: vi.fn(), working: false, setWorking: vi.fn(), selectSource: vi.fn(),
      sceneRuntimePort: {} as never, programSceneId: program.programSceneId, canTransition: program.canTransition,
      commitProgram: program.commitProgram, finishProgramTransition: program.finishOutgoingProgram,
    });
    return { actions, monitors: { preview: project.activeSceneId, program: program.programSceneId } };
  }).result;
}

it('swaps Preview and Program on every transition in Studio Mode', () => {
  const result = renderScenes(true);
  const transition = (sceneId?: string) => {
    act(() => result.current.actions.transitionScene(sceneId));
    act(() => result.current.actions.finishTransition());
    return result.current.monitors;
  };
  expect(transition()).toEqual({ preview: 'camera', program: 'slides' });
  expect(transition()).toEqual({ preview: 'slides', program: 'camera' });
  // A scene sent straight to Program, as a double-click does, leaves the one it replaced ready to go back to.
  expect(transition('welcome')).toEqual({ preview: 'camera', program: 'welcome' });
});

it('moves Preview along with Program when Studio Mode is off', () => {
  const result = renderScenes(false);
  act(() => result.current.actions.chooseScene('slides'));
  expect(result.current.monitors).toEqual({ preview: 'slides', program: 'slides' });
});
