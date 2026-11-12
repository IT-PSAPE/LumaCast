import { useMemo, type Dispatch, type SetStateAction } from 'react';
import type { StreamAPI } from '../../shared/desktop-api';
import type { StreamPlatform } from '../../shared/platform-capabilities';
import { buildAppMenus } from '../shared/app-menu';
import { friendlyError } from '../shared/friendly-error';
import { useAppMenu, useNativeMenu } from '../features/chrome';
import { useHotkeys } from '../features/hotkeys';
import type { WorkbenchDockFeatures } from './workbench-context';
import type { UseWorkbenchLayoutResult } from '../features/workbench';

export interface UseAppCommandsParams {
  api: StreamAPI;
  platform: StreamPlatform;
  features: Pick<WorkbenchDockFeatures, 'workspace' | 'sources' | 'scenes' | 'multiview' | 'recording' | 'streaming' | 'replayBuffer'>;
  workbench: UseWorkbenchLayoutResult;
  multiviewWindowOpen: boolean;
  setActionError: (message: string) => void;
  openSettings: () => void;
  startSelectedDestinations: () => void;
  setAboutDialogOpen: Dispatch<SetStateAction<boolean>>;
  setShortcutsDialogOpen: Dispatch<SetStateAction<boolean>>;
}

/**
 * Keyboard shortcuts and the application menu. Both read the same feature
 * actions, so they are wired together: one place decides what each command does.
 */
export function useAppCommands({
  api, platform, features, workbench, multiviewWindowOpen, setActionError, openSettings, startSelectedDestinations,
  setAboutDialogOpen, setShortcutsDialogOpen,
}: UseAppCommandsParams) {
  const { workspace, sources, scenes, multiview, recording, streaming, replayBuffer } = features;
  const { project, setProjectValue } = workspace;

  const hotkeys = useHotkeys({
    api, project, setProjectValue, setActionError,
    selectedSource: sources.selectedSource, nudgeSelectedSources: sources.nudgeSelectedSources, resizeSelectedSources: sources.resizeSelectedSources,
    updateSource: sources.updateSource, fitSource: sources.fitSource,
    stretchSource: sources.stretchSource, centerSource: sources.centerSource,
    undoSceneEdit: workspace.undoSceneEdit, redoSceneEdit: workspace.redoSceneEdit,
    pasteSource: sources.pasteSource, removeSelectedSource: sources.removeSelectedSource, copySelectedSource: sources.copySelectedSource,
    sourceClipboardAvailable: sources.sourceClipboardAvailable, chooseScene: scenes.chooseScene,
    startRecording: recording.startRecording, stopRecording: recording.stopRecording, isRecording: recording.isActive,
    isActivelyRecording: recording.isActivelyRecording,
    stopStreaming: streaming.stopStreaming, isStreaming: streaming.isActive, openStreamDialog: startSelectedDestinations,
    startReplayBuffer: replayBuffer.startReplayBuffer, stopReplayBuffer: replayBuffer.stopReplayBuffer, saveReplay: replayBuffer.saveReplay,
    isReplayBufferActive: replayBuffer.isActive,
    openSettings,
  });

  // Hooks must run on every render, including the loading and error states.
  const appMenuContext = useAppMenu({
    platform,
    project,
    multiviewWindowOpen,
    undoAvailable: workspace.undoAvailable,
    redoAvailable: workspace.redoAvailable,
    selectedSource: sources.selectedSource,
    sourceClipboardAvailable: sources.sourceClipboardAvailable,
    workbenchLayout: workbench.workbenchLayout,
    collections: workspace.collections,
    activeCollectionId: workspace.activeCollectionId,
    profiles: workspace.profiles,
    activeProfileId: workspace.activeProfileId,
    openSettings,
    onQuit: () => { void api.quit().catch((error) => setActionError(`Stream could not quit: ${friendlyError(error)}`)); },
    importCollectionFromFile: workspace.importCollectionFromFile,
    exportActiveCollection: workspace.exportActiveCollection,
    showRecordingsFolder: recording.showRecordingsFolder,
    remuxRecording: recording.remuxRecording,
    undoSceneEdit: workspace.undoSceneEdit,
    redoSceneEdit: workspace.redoSceneEdit,
    copySelectedSource: sources.copySelectedSource,
    pasteSource: sources.pasteSource,
    removeSelectedSource: sources.removeSelectedSource,
    fitSource: sources.fitSource,
    stretchSource: sources.stretchSource,
    centerSource: sources.centerSource,
    resetSourceTransform: sources.resetSourceTransform,
    toggleStudioMode: scenes.toggleStudioMode,
    toggleMultiviewWindow: multiview.toggleMultiviewWindow,
    openProjector: multiview.openProjector,
    toggleDock: workbench.toggleDock,
    moveDock: workbench.moveDock,
    resetUi: workbench.resetUi,
    activateCollection: workspace.activateCollection,
    openCollectionDialog: workspace.openCollectionDialog,
    activateProfile: workspace.activateProfile,
    openProfileDialog: workspace.openProfileDialog,
    importProfileFromFile: workspace.importProfileFromFile,
    exportActiveProfile: workspace.exportActiveProfile,
    setAboutDialogOpen,
    setShortcutsDialogOpen,
  });
  const appMenus = useMemo(() => project ? buildAppMenus(appMenuContext) : [{
    id: 'file', label: 'File', entries: [{ id: 'file.quit', label: 'Quit', onSelect: appMenuContext.actions.quit }],
  }], [appMenuContext, project]);
  useNativeMenu({ api, platform, menus: appMenus });

  return { hotkeys, appMenus };
}
