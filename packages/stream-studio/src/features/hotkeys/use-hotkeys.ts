import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { classifyHotkeyCapture } from './hotkey-capture';
import type {
  StreamAPI, StreamGlobalHotkeys, StreamHotkeyAction, StreamProject, StreamSource,
} from '@lumacast/stream-model';
import { useWindowShortcuts, type WindowShortcuts } from './use-window-shortcuts';
import { friendlyError } from '../../shared/friendly-error';

export interface UseHotkeysParams extends WindowShortcuts {
  api: StreamAPI;
  project: StreamProject | null;
  setProjectValue: (update: (current: StreamProject) => StreamProject) => void;
  setActionError: (message: string) => void;
  updateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void;
  chooseScene: (sceneId: string) => void;
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  isRecording: () => boolean;
  stopStreaming: () => void;
  isStreaming: () => boolean;
  openStreamDialog: () => void;
  startReplayBuffer: () => Promise<void>;
  stopReplayBuffer: () => void;
  saveReplay: () => Promise<void>;
  isReplayBufferActive: () => boolean;
}

export interface UseHotkeysResult {
  hotkeyDraft: StreamGlobalHotkeys | null;
  sceneSwitchHotkeyDraft: Record<string, string>;
  sourceVisibilityHotkeyDraft: Record<string, string>;
  hotkeyError: string;
  registrationError: string;
  hotkeysWorking: boolean;
  applyHotkeys: () => Promise<void>;
  captureHotkey: (action: StreamHotkeyAction, event: ReactKeyboardEvent<HTMLInputElement>) => void;
  captureSceneSwitchHotkey: (sceneId: string, event: ReactKeyboardEvent<HTMLInputElement>) => void;
  captureSourceVisibilityHotkey: (sourceId: string, event: ReactKeyboardEvent<HTMLInputElement>) => void;
}

/** System-wide Stream shortcuts, Settings capture and the separate focused window handler. */
export function useHotkeys(params: UseHotkeysParams): UseHotkeysResult {
  const {
    api, project, setProjectValue, setActionError, updateSource, chooseScene, startRecording,
    stopRecording, isRecording, stopStreaming, isStreaming, openStreamDialog, startReplayBuffer,
    stopReplayBuffer, saveReplay, isReplayBufferActive,
  } = params;
  useWindowShortcuts(params);

  const [hotkeyDraft, setHotkeyDraft] = useState<StreamGlobalHotkeys | null>(null);
  const [sceneSwitchHotkeyDraft, setSceneSwitchHotkeyDraft] = useState<Record<string, string>>({});
  const [sourceVisibilityHotkeyDraft, setSourceVisibilityHotkeyDraft] = useState<Record<string, string>>({});
  const [hotkeyError, setHotkeyError] = useState('');
  const [registrationError, setRegistrationError] = useState('');
  const [hotkeysWorking, setHotkeysWorking] = useState(false);

  const hotkeyDispatch = useRef<((action: StreamHotkeyAction) => void) | null>(null);

  const projectHotkeys = project?.hotkeys;
  const projectSceneSwitchHotkeys = project?.sceneSwitchHotkeys;
  const projectSourceVisibilityHotkeys = project?.sourceVisibilityHotkeys;
  useEffect(() => {
    if (!projectHotkeys || !projectSceneSwitchHotkeys || !projectSourceVisibilityHotkeys) return;
    setHotkeyDraft({ ...projectHotkeys });
    setSceneSwitchHotkeyDraft({ ...projectSceneSwitchHotkeys });
    setSourceVisibilityHotkeyDraft({ ...projectSourceVisibilityHotkeys });
    let active = true;
    void api.setGlobalHotkeys(projectHotkeys, projectSceneSwitchHotkeys, projectSourceVisibilityHotkeys).then(() => {
      if (active) setRegistrationError('');
    }, error => {
      if (!active) return;
      const message = friendlyError(error);
      setRegistrationError(message);
      setActionError(`Global shortcuts could not be registered: ${message}`);
    });
    return () => { active = false; };
  }, [api, projectHotkeys, projectSceneSwitchHotkeys, projectSourceVisibilityHotkeys, setActionError]);

  const projectReady = project !== null;
  useEffect(() => projectReady ? api.onGlobalHotkey((action) => hotkeyDispatch.current?.(action)) : undefined, [api, projectReady]);

  hotkeyDispatch.current = (action) => {
    if (action.startsWith('toggleSourceVisibility:')) {
      const sourceId = action.slice('toggleSourceVisibility:'.length);
      updateSource(sourceId, (source) => ({ ...source, visible: !source.visible }));
    } else if (action.startsWith('switchScene:')) {
      chooseScene(action.slice('switchScene:'.length));
    } else if (action === 'toggleStreaming') {
      if (isStreaming()) stopStreaming();
      else openStreamDialog();
    } else if (action === 'toggleRecording') {
      if (isRecording()) stopRecording(); else void startRecording();
    } else if (action === 'toggleReplayBuffer') {
      if (isReplayBufferActive()) stopReplayBuffer(); else void startReplayBuffer();
    } else if (isReplayBufferActive()) {
      void saveReplay();
    } else {
      setActionError('Start the replay buffer before saving a replay.');
    }
  };

  const applyHotkeys = async () => {
    if (!project || !hotkeyDraft || hotkeysWorking) return;
    setHotkeysWorking(true);
    setHotkeyError('');
    try {
      await api.setGlobalHotkeys(hotkeyDraft, sceneSwitchHotkeyDraft, sourceVisibilityHotkeyDraft);
      setProjectValue((current) => ({ ...current, hotkeys: hotkeyDraft, sceneSwitchHotkeys: sceneSwitchHotkeyDraft, sourceVisibilityHotkeys: sourceVisibilityHotkeyDraft }));
    } catch (error) {
      setHotkeyError(friendlyError(error));
    } finally { setHotkeysWorking(false); }
  };

  const captureHotkey = (action: StreamHotkeyAction, event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || !hotkeyDraft) return;
    const result = classifyHotkeyCapture(event, api.platform);
    if (result.kind === 'ignore') return;
    if (result.kind === 'cancel') {
      setHotkeyError('');
      event.currentTarget.blur();
      return;
    }
    if (result.kind === 'clear') {
      setHotkeyError('');
      setHotkeyDraft((current) => current ? { ...current, [action]: '' } : current);
      return;
    }
    if (result.kind === 'invalid') {
      setHotkeyError(result.error);
      return;
    }
    setHotkeyError('');
    setHotkeyDraft((current) => current ? { ...current, [action]: result.value } : current);
  };

  const captureSceneSwitchHotkey = (sceneId: string, event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const result = classifyHotkeyCapture(event, api.platform);
    if (result.kind === 'ignore') return;
    if (result.kind === 'cancel') {
      setHotkeyError('');
      event.currentTarget.blur();
      return;
    }
    if (result.kind === 'clear') {
      setHotkeyError('');
      setSceneSwitchHotkeyDraft((current) => ({ ...current, [sceneId]: '' }));
      return;
    }
    if (result.kind === 'invalid') {
      setHotkeyError(result.error);
      return;
    }
    setHotkeyError('');
    setSceneSwitchHotkeyDraft((current) => ({ ...current, [sceneId]: result.value }));
  };

  const captureSourceVisibilityHotkey = (sourceId: string, event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const result = classifyHotkeyCapture(event, api.platform);
    if (result.kind === 'ignore') return;
    if (result.kind === 'cancel') {
      setHotkeyError('');
      event.currentTarget.blur();
      return;
    }
    if (result.kind === 'clear') {
      setHotkeyError('');
      setSourceVisibilityHotkeyDraft((current) => ({ ...current, [sourceId]: '' }));
      return;
    }
    if (result.kind === 'invalid') {
      setHotkeyError(result.error);
      return;
    }
    setHotkeyError('');
    setSourceVisibilityHotkeyDraft((current) => ({ ...current, [sourceId]: result.value }));
  };

  return {
    hotkeyDraft, sceneSwitchHotkeyDraft, sourceVisibilityHotkeyDraft, hotkeyError, registrationError, hotkeysWorking,
    applyHotkeys, captureHotkey, captureSceneSwitchHotkey, captureSourceVisibilityHotkey,
  };
}
