import type { RefObject } from 'react';
import type { VideoEncoderFamily } from '../../shared/desktop-api';
import { SettingsDialog } from '../dialogs/settings-dialog';
import type { useHotkeys } from '../features/hotkeys';
import { useWorkbenchContext } from './workbench-context';

export interface SettingsDialogContainerProps {
  openerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  hotkeys: ReturnType<typeof useHotkeys>;
  videoEncoderOptions: ReadonlyArray<{ value: VideoEncoderFamily; label: string }>;
  systemVideoEncoder: VideoEncoderFamily | null;
  monitorDeviceSelectionSupported: boolean;
}

/** Binds the Settings dialog's pages to the streaming, capture, recording, replay-buffer and hotkey features. */
export function SettingsDialogContainer({ openerRef, onClose, hotkeys, videoEncoderOptions, systemVideoEncoder, monitorDeviceSelectionSupported }: SettingsDialogContainerProps) {
  const { platform, features, runtime, actions } = useWorkbenchContext();
  const { workspace, streaming, capture, recording, replayBuffer } = features;
  return <SettingsDialog
    settingsOpenerRef={openerRef}
    onClose={onClose}
    project={runtime.project}
    setProjectValue={workspace.setProjectValue}
    platform={platform}
    streamServiceSettings={streaming.streamServiceSettings}
    streamDestinationsLocked={streaming.isActive() || runtime.providerOperationCount > 0}
    streamSettingsSaveError={streaming.streamSettingsSaveError}
    onSaveStreamServiceSettings={(next) => {
      if (!streaming.isActive() && !actions.hasProviderOperations()) streaming.setStreamServiceSettings(next);
    }}
    onRemuxRecording={() => void recording.remuxRecording()}
    audio={{
      monitorDeviceSelectionSupported,
      audioSettings: capture.audioSettings,
      audioOutputDevices: capture.audioOutputDevices,
      audioSettingsError: capture.audioSettingsError,
      onUpdateMonitoringDevice: (deviceId) => void capture.updateMonitoringDevice(deviceId),
    }}
    replayBufferDurationSeconds={replayBuffer.replayBufferDurationSeconds}
    setReplayBufferDurationSeconds={replayBuffer.setReplayBufferDurationSeconds}
    replayBufferStartedAt={replayBuffer.replayBufferStartedAt}
    recording={{
      recordingPreferences: recording.recordingPreferences,
      setRecordingPreferences: recording.setRecordingPreferences,
      recordingPreferencesError: recording.recordingPreferencesError,
      onChooseDirectory: () => void recording.chooseRecordingDirectory(),
      onUseDefaultDirectory: () => void recording.useDefaultRecordingDirectory(),
      onFilenameBlur: recording.handleRecordingFilenameBlur,
    }}
    recordingStartedAt={recording.recordingStartedAt}
    recordingFinalizing={recording.recordingFinalizing}
    videoEncoderOptions={videoEncoderOptions}
    systemVideoEncoder={systemVideoEncoder}
    hotkeys={{
      hotkeyDraft: hotkeys.hotkeyDraft,
      sceneSwitchHotkeyDraft: hotkeys.sceneSwitchHotkeyDraft,
      sourceVisibilityHotkeyDraft: hotkeys.sourceVisibilityHotkeyDraft,
      hotkeyError: hotkeys.hotkeyError,
      hotkeysWorking: hotkeys.hotkeysWorking,
      onCaptureHotkey: hotkeys.captureHotkey,
      onCaptureSceneSwitchHotkey: hotkeys.captureSceneSwitchHotkey,
      onCaptureSourceVisibilityHotkey: hotkeys.captureSourceVisibilityHotkey,
      onApply: () => void hotkeys.applyHotkeys(),
    }}
  />;
}
