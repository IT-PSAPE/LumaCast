import type { StreamAPI } from '@lumacast/stream-model';
import { useHotkeys } from '../features/hotkeys';
import type { WorkbenchDockFeatures } from './workbench-context';

export interface UseAppCommandsParams {
  api: StreamAPI;
  features: Pick<WorkbenchDockFeatures, 'workspace' | 'sources' | 'scenes' | 'recording' | 'streaming' | 'replayBuffer'>;
  setActionError: (message: string) => void;
  openSettings: () => void;
  startSelectedDestinations: () => void;
  hostOwnsSettings: boolean;
  working: boolean;
  /** Gate for in-window keyboard shortcuts; see `useStreamShortcuts`. */
  windowShortcutsEnabled: { readonly current: boolean };
}

/** Hotkey state: global hotkeys, the Settings capture inputs, and in-window shortcuts behind `windowShortcutsEnabled`. */
export function useAppCommands({
  api, features, setActionError, openSettings, startSelectedDestinations, windowShortcutsEnabled, hostOwnsSettings, working,
}: UseAppCommandsParams) {
  const { workspace, sources, scenes, recording, streaming, replayBuffer } = features;
  const { project, setProjectValue } = workspace;

  return useHotkeys({
    api, project, setProjectValue, setActionError,
    sources, working, updateSource: sources.updateSource,
    undoSceneEdit: workspace.undoSceneEdit, redoSceneEdit: workspace.redoSceneEdit,
    chooseScene: scenes.chooseScene,
    startRecording: recording.startRecording, stopRecording: recording.stopRecording, isRecording: recording.isActive,
    stopStreaming: streaming.stopStreaming, isStreaming: streaming.isActive, openStreamDialog: startSelectedDestinations,
    startReplayBuffer: replayBuffer.startReplayBuffer, stopReplayBuffer: replayBuffer.stopReplayBuffer, saveReplay: replayBuffer.saveReplay,
    isReplayBufferActive: replayBuffer.isActive,
    openSettings: hostOwnsSettings ? undefined : openSettings, windowShortcutsEnabled,
  });
}
