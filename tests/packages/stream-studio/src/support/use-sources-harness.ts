import { useRef, useState } from 'react';
import { vi } from 'vitest';
import { flattenSourceNodes, type StreamAPI, type StreamProject } from '@lumacast/stream-model';
import { useSources } from '../../../../../packages/stream-studio/src/features/sources/use-sources';

/** `useSources` over a real project state, with every runtime dependency stubbed. Render it inside `renderHook`. */
export function useSourcesHarness({ api, createProject, setActionError, workspaceKey = 'collection-a:profile-a' }: {
  api: object;
  createProject: () => StreamProject;
  setActionError: (message: string) => void;
  workspaceKey?: string;
}) {
  const [project, setProject] = useState<StreamProject>(createProject);
  const [currentWorkspaceKey, setWorkspaceKey] = useState(workspaceKey);
  const [working, setWorking] = useState(false);
  const projectRef = useRef<StreamProject | null>(project);
  projectRef.current = project;
  const activeScene = project.scenes.find((scene) => scene.id === project.activeSceneId) ?? null;
  const sources = useSources({
    api: api as unknown as StreamAPI, project, projectRef, workspaceKey: currentWorkspaceKey,
    allSources: activeScene ? flattenSourceNodes(activeScene.sources) : [], activeScene, liveScene: activeScene,
    setProjectValue: setProject, setActionError, working, setWorking,
    videoElements: useRef(new Map()), imageElements: useRef(new Map()), mediaElements: useRef(new Map()),
    runtimes: useRef(new Map()), mixer: useRef(null), applicationAudioInputs: useRef(new Map()),
    applicationAudioSessions: useRef(new Map()), attachRuntime: vi.fn(), stopRuntime: vi.fn(),
    startApplicationAudioRuntime: vi.fn(), startSystemAudioRuntime: vi.fn(), clearNoiseSuppressionPreference: vi.fn(),
  });
  return { project, setProject, workspaceKey: currentWorkspaceKey, setWorkspaceKey, sources, working };
}
