import type { useHotkeys } from '../features/hotkeys';
import type { useRecording } from '../features/recording';
import type { AudioSettingsBundle, HotkeysDraftBundle, RecordingPreferencesBundle } from '../dialogs/settings-pages';
import type { UseCaptureResult } from '../features/capture';

/** The recording feature as the settings pages' recording-preferences bundle. */
export function recordingPreferencesBundle(recording: ReturnType<typeof useRecording>): RecordingPreferencesBundle {
  return {
    recordingPreferences: recording.recordingPreferences,
    setRecordingPreferences: recording.setRecordingPreferences,
    recordingPreferencesError: recording.recordingPreferencesError,
    onChooseDirectory: () => void recording.chooseRecordingDirectory(),
    onUseDefaultDirectory: () => void recording.useDefaultRecordingDirectory(),
    onFilenameBlur: recording.handleRecordingFilenameBlur,
  };
}

/** The capture feature as the settings pages' audio bundle. */
export function audioSettingsBundle(capture: UseCaptureResult, monitorDeviceSelectionSupported: boolean): AudioSettingsBundle {
  return {
    monitorDeviceSelectionSupported,
    audioSettings: capture.audioSettings,
    audioOutputDevices: capture.audioOutputDevices,
    audioSettingsError: capture.audioSettingsError,
    onUpdateMonitoringDevice: (deviceId) => void capture.updateMonitoringDevice(deviceId),
  };
}

/** The hotkeys feature as the settings pages' hotkeys bundle. */
export function hotkeysBundle(hotkeys: ReturnType<typeof useHotkeys>): HotkeysDraftBundle {
  return {
    hotkeyDraft: hotkeys.hotkeyDraft,
    sceneSwitchHotkeyDraft: hotkeys.sceneSwitchHotkeyDraft,
    sourceVisibilityHotkeyDraft: hotkeys.sourceVisibilityHotkeyDraft,
    hotkeyError: hotkeys.hotkeyError,
    hotkeysWorking: hotkeys.hotkeysWorking,
    onCaptureHotkey: hotkeys.captureHotkey,
    onCaptureSceneSwitchHotkey: hotkeys.captureSceneSwitchHotkey,
    onCaptureSourceVisibilityHotkey: hotkeys.captureSourceVisibilityHotkey,
    onApply: () => void hotkeys.applyHotkeys(),
  };
}
