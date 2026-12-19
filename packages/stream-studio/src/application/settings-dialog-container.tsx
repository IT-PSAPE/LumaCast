import type { RefObject } from 'react';
import type { VideoEncoderFamily } from '@lumacast/stream-model';
import { SettingsDialog } from '../dialogs/settings-dialog';
import type { useHotkeys } from '../features/hotkeys';
import { audioSettingsBundle, hotkeysBundle, recordingPreferencesBundle } from './settings-bundles';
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
    streamDestinationsLocked={runtime.providerOperationCount > 0}
    lockedStreamServices={streaming.activeOutputIds}
    streamSettingsSaveError={streaming.streamSettingsSaveError}
    onSaveStreamServiceSettings={(next) => {
      if (!streaming.isOutputActive(next.service) && !actions.hasProviderOperations()) streaming.setStreamServiceSettings(next);
    }}
    onRemuxRecording={() => void recording.remuxRecording()}
    audio={audioSettingsBundle(capture, monitorDeviceSelectionSupported)}
    replayBufferDurationSeconds={replayBuffer.replayBufferDurationSeconds}
    setReplayBufferDurationSeconds={replayBuffer.setReplayBufferDurationSeconds}
    replayBufferStartedAt={replayBuffer.replayBufferStartedAt}
    recording={recordingPreferencesBundle(recording)}
    recordingStartedAt={recording.recordingStartedAt}
    recordingFinalizing={recording.recordingFinalizing}
    videoEncoderOptions={videoEncoderOptions}
    systemVideoEncoder={systemVideoEncoder}
    hotkeys={hotkeysBundle(hotkeys)}
  />;
}
