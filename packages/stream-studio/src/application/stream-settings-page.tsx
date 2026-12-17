import { useEffect, useLayoutEffect, useRef } from 'react';
import { Banner } from '@lumacast/ui';
import { getStreamKey, updateStreamServiceSettings } from '@lumacast/stream-model';
import { STREAM_SETTINGS_PAGES, useYouTubeChannel, useZoomChannel, type StreamSettingsPageId } from '../features/channels';
import { AdvancedPage, AudioPage, ChannelsPage, EncodingPage, HotkeysPage, RecordingPage, VideoPage } from '../dialogs/settings-pages';
import type { SettingsDraftErrors } from '../dialogs/settings-draft';
import { useSettingsDraft, type SettingsDraftController } from '../dialogs/use-settings-draft';
import { audioSettingsBundle, hotkeysBundle, recordingPreferencesBundle } from './settings-bundles';
import { useStreamStudio } from './stream-studio-context';
import { useWorkbenchContext } from './workbench-context';

const AUTO_APPLY_DELAY_MS = 400;

function errorPage(field: keyof SettingsDraftErrors): 'encoding' | 'recording' | 'video' {
  if (field.startsWith('stream')) return 'encoding';
  if (field.startsWith('recording')) return 'recording';
  return 'video';
}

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
  const { platform, features, runtime } = useWorkbenchContext();
  const { workspace, streaming, capture, recording, replayBuffer } = features;
  const { registerSettingsCommit } = streaming;
  const draft = useSettingsDraft({
    output: runtime.project.output,
    audioSettings: capture.audioSettings,
    recordingPreferences: recording.recordingPreferences,
    replayBufferDurationSeconds: replayBuffer.replayBufferDurationSeconds,
    streamServiceSettings: streaming.streamServiceSettingsLoaded ? streaming.streamServiceSettings : undefined,
    streamLocked: false,
    platform,
  }, {
    setProjectValue: workspace.setProjectValue,
    onUpdateMonitoringDevice: capture.updateMonitoringDevice,
    onFilenameBlur: recording.handleRecordingFilenameBlur,
    setReplayBufferDurationSeconds: replayBuffer.setReplayBufferDurationSeconds,
    // Only the custom server and key live here. Keep other destinations and account choices current.
    onSaveStreamServiceSettings: (next) => {
      // The fields are disabled while the output runs. Edits made before it
      // started still need to be saved, even during another provider operation.
      const custom = updateStreamServiceSettings(next, { service: 'custom' });
      streaming.setStreamServiceSettings((current) => updateStreamServiceSettings(current, {
        service: 'custom', customServer: custom.customServer, streamKey: getStreamKey(custom),
        legacyKeyNeedsReentry: next.legacyKeyNeedsReentry,
      }));
    },
  });

  const { hasValidChanges, apply, flush } = draft;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    if (!hasValidChanges) return;
    const timer = window.setTimeout(() => applyRef.current(), AUTO_APPLY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [hasValidChanges, draft.draft]);
  // Navigation and quit can happen before the debounce. Commit valid edits in both cases.
  useLayoutEffect(() => {
    let mounted = true;
    const unregister = registerSettingsCommit(() => {
      const saving = flushRef.current();
      if (!mounted) void saving.then(unregister, () => undefined);
      return saving;
    });
    return () => {
      mounted = false;
      // Keep a failed or pending save registered so quit can retry or await it.
      void flushRef.current().then(unregister, () => undefined);
    };
  }, [registerSettingsCommit]);

  const recordingLocked = recording.recordingStartedAt !== null || recording.recordingFinalizing;
  const encoding = { output: draft.draft.output, errors: draft.errors, updateOutput: draft.updateOutput, videoEncoderOptions: settings.videoEncoderOptions, systemVideoEncoder: settings.systemVideoEncoder, platform };
  const hiddenErrors = [...new Set((Object.keys(draft.errors) as Array<keyof SettingsDraftErrors>).map(errorPage))].filter((error) => error !== page);

  const renderPage = () => { switch (page) {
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
  } };
  return <>
    {hiddenErrors.map((error) => <Banner key={error} tone="warning" size="sm">Invalid values on {error[0].toUpperCase() + error.slice(1)} will keep their previous settings.</Banner>)}
    {renderPage()}
  </>;
}
