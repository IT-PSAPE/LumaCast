import { useEffect, useRef } from 'react';
import { Banner } from '@lumacast/ui';
import { STREAM_SETTINGS_PAGES, useYouTubeChannel, useZoomChannel, type StreamSettingsPageId } from '../features/channels';
import { AdvancedPage, AudioPage, ChannelsPage, EncodingPage, HotkeysPage, RecordingPage, VideoPage } from '../dialogs/settings-pages';
import { useSettingsDraft, type SettingsDraftController } from '../dialogs/use-settings-draft';
import { audioSettingsBundle, hotkeysBundle, recordingPreferencesBundle } from './settings-bundles';
import { useStreamStudio } from './stream-studio-context';
import { useWorkbenchContext } from './workbench-context';

const AUTO_APPLY_DELAY_MS = 400;

export { STREAM_SETTINGS_PAGES };
export type { StreamSettingsPageId };

export interface StreamSettingsPageProps {
  page: StreamSettingsPageId;
}

/** Channels page: binds the account hooks, which must run on this page only. */
function ChannelsSettings({ draft }: { draft: SettingsDraftController }) {
  const { api, features, actions } = useWorkbenchContext();
  const { streaming } = features;
  const settings = streaming.streamServiceSettings;
  const youtube = useYouTubeChannel({
    api, settings, status: streaming.outputStatuses.youtube ?? { state: 'stopped' },
    outputActive: streaming.isOutputActive('youtube'), onOperationStart: actions.beginProviderOperation,
    onChange: (next) => streaming.setStreamServiceSettings((current) => ({ ...current, youtube: next.youtube })),
  });
  const zoom = useZoomChannel({
    api, settings, status: streaming.outputStatuses.zoom ?? { state: 'stopped' },
    selectionLocked: streaming.isOutputActive('zoom'), onOperationStart: actions.beginProviderOperation,
    onChange: (next) => streaming.setStreamServiceSettings((current) => ({ ...current, zoom: next.zoom })),
  });
  return <ChannelsPage
    youtube={youtube}
    zoom={zoom}
    settings={draft.draft.streamServiceSettings}
    customLocked={streaming.isOutputActive('custom')}
    saveError={streaming.streamSettingsSaveError}
    onUpdate={draft.updateStreamService}
  />;
}

/**
 * One page of the Stream settings (channels, encoding, recording, video, audio, hotkeys, advanced) for an app that
 * shows settings as a screen. Edits are validated as in LumaStream's dialog and applied as soon as they are valid, so
 * there is no OK or Apply; a page with an invalid field keeps the last good value.
 */
export function StreamSettingsPage({ page }: StreamSettingsPageProps) {
  return <div className="settings-screen"><SettingsPageContent page={page} /></div>;
}

function SettingsPageContent({ page }: StreamSettingsPageProps) {
  const { hotkeys, settings } = useStreamStudio();
  const { platform, features, runtime, actions } = useWorkbenchContext();
  const { workspace, streaming, capture, recording, replayBuffer } = features;
  const draft = useSettingsDraft({
    output: runtime.project.output,
    audioSettings: capture.audioSettings,
    recordingPreferences: recording.recordingPreferences,
    replayBufferDurationSeconds: replayBuffer.replayBufferDurationSeconds,
    streamServiceSettings: streaming.streamServiceSettings,
    streamLocked: false,
    platform,
  }, {
    setProjectValue: workspace.setProjectValue,
    onUpdateMonitoringDevice: (deviceId) => void capture.updateMonitoringDevice(deviceId),
    onFilenameBlur: recording.handleRecordingFilenameBlur,
    setReplayBufferDurationSeconds: replayBuffer.setReplayBufferDurationSeconds,
    // Only the custom server and key live on these pages: keep the YouTube and Zoom choices made on the cards.
    onSaveStreamServiceSettings: (next) => {
      if (streaming.isOutputActive('custom') || actions.hasProviderOperations()) return;
      streaming.setStreamServiceSettings((current) => ({ ...next, youtube: current.youtube, zoom: current.zoom }));
    },
  });

  const { dirty, hasErrors, apply } = draft;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    if (!dirty || hasErrors) return;
    const timer = window.setTimeout(() => applyRef.current(), AUTO_APPLY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [dirty, hasErrors, draft.draft]);
  // Leaving the page applies what is valid, so a quick edit is never lost.
  const flushRef = useRef({ dirty, hasErrors });
  flushRef.current = { dirty, hasErrors };
  useEffect(() => () => {
    if (flushRef.current.dirty && !flushRef.current.hasErrors) applyRef.current();
  }, []);

  const recordingLocked = recording.recordingStartedAt !== null || recording.recordingFinalizing;
  const encoding = { output: draft.draft.output, errors: draft.errors, updateOutput: draft.updateOutput, videoEncoderOptions: settings.videoEncoderOptions, systemVideoEncoder: settings.systemVideoEncoder, platform };

  switch (page) {
    case 'channels':
      return <ChannelsSettings draft={draft} />;
    case 'encoding':
      return <EncodingPage {...encoding} />;
    case 'recording':
      return <RecordingPage
        {...encoding}
        recording={recordingPreferencesBundle(recording)}
        updateRecordingPreferences={draft.updateRecordingPreferences}
        filenameFormat={draft.draft.recordingPreferences.filenameFormat}
        recordingLocked={recordingLocked}
        replayBufferStartedAt={replayBuffer.replayBufferStartedAt}
        replay={{ seconds: draft.draft.replayBufferDurationSeconds, disabled: replayBuffer.replayBufferStartedAt !== null, onChange: (seconds) => draft.setDraft((current) => ({ ...current, replayBufferDurationSeconds: seconds })) }}
      />;
    case 'video':
      return <VideoPage output={draft.draft.output} errors={draft.errors} updateOutput={draft.updateOutput} />;
    case 'audio':
      return <AudioPage audio={audioSettingsBundle(capture, settings.monitorDeviceSelectionSupported)} monitoringDeviceId={draft.draft.audioSettings.monitoringDeviceId} updateAudio={draft.updateAudioSettings} />;
    case 'hotkeys':
      return <HotkeysPage project={runtime.project} hotkeys={hotkeysBundle(hotkeys)} />;
    case 'advanced':
      return <AdvancedPage onRemuxRecording={() => void recording.remuxRecording()} />;
    default:
      return <Banner tone="warning" size="sm">Unknown settings page</Banner>;
  }
}
