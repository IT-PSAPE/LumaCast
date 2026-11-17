import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { Banner, Modal, Button, Tabs } from '@lumacast/ui';
import { type StreamAudioSettings, type StreamOutputConfiguration, type StreamProject, type StreamRecordingPreferences, type StreamServiceSettings, type VideoEncoderFamily, type YouTubeBroadcastDraft } from '../../shared/desktop-api';
import { type StreamPlatform } from '../../shared/platform-capabilities';
import { getStreamService, type StreamServiceId } from '../../shared/stream-services';
import { applySettingsDraft, cloneStreamServiceSettings, createSettingsDraft, hasSettingsDraftErrors, isSettingsDraftDirty, validateSettingsDraft, type SettingsDraft, type SettingsDraftErrors, type SettingsPage } from './settings-draft';
import { AdvancedPage, AudioPage, GeneralPage, HotkeysPage, OutputPage, StreamPage, VideoPage, type AudioSettingsBundle, type HotkeysDraftBundle, type RecordingPreferencesBundle } from './settings-pages';
import './settings-dialog.css';

export interface SettingsDialogProps {
  settingsOpenerRef: { current: HTMLElement | null };
  onClose: () => void;
  project: StreamProject;
  setProjectValue: (update: (current: StreamProject) => StreamProject) => void;
  audio: AudioSettingsBundle;
  replayBufferDurationSeconds: number;
  setReplayBufferDurationSeconds: Dispatch<SetStateAction<number>>;
  replayBufferStartedAt: number | null;
  recording: RecordingPreferencesBundle;
  recordingStartedAt: number | null;
  recordingFinalizing: boolean;
  videoEncoderOptions: ReadonlyArray<{ value: VideoEncoderFamily; label: string }>;
  systemVideoEncoder: VideoEncoderFamily | null;
  hotkeys: HotkeysDraftBundle;
  /** Used for the hardware-encoding toggle label and encoder-availability checks. Defaults to 'win32' when omitted. */
  platform?: StreamPlatform;
  /** Stream destination + YouTube broadcast draft, shared with the YouTube dock. The Stream page shows a disabled empty state when this is omitted. */
  streamServiceSettings?: StreamServiceSettings;
  onSaveStreamServiceSettings?: (settings: StreamServiceSettings) => void;
  streamDestinationsLocked?: boolean;
  /** Why the stream service settings (typically the key) could not be saved, if the last save failed. */
  streamSettingsSaveError?: string | null;
  /** Page to open on first render; defaults to the last page visited this session. */
  initialPage?: SettingsPage;
  onRemuxRecording?: () => void;
}

const SETTINGS_PAGES: ReadonlyArray<{ id: SettingsPage; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'stream', label: 'Stream' },
  { id: 'output', label: 'Output' },
  { id: 'audio', label: 'Audio' },
  { id: 'video', label: 'Video' },
  { id: 'hotkeys', label: 'Hotkeys' },
  { id: 'advanced', label: 'Advanced' },
];

// Persists only for the life of the renderer (module-local), matching "last
// page visited this session" rather than anything written to disk.
let lastSettingsPage: SettingsPage = 'general';

export function SettingsDialog({
  settingsOpenerRef,
  onClose,
  project,
  setProjectValue,
  audio,
  replayBufferDurationSeconds,
  setReplayBufferDurationSeconds,
  replayBufferStartedAt,
  recording,
  recordingStartedAt,
  recordingFinalizing,
  videoEncoderOptions,
  systemVideoEncoder,
  hotkeys,
  platform,
  streamServiceSettings,
  onSaveStreamServiceSettings,
  streamDestinationsLocked = false,
  streamSettingsSaveError = null,
  initialPage,
  onRemuxRecording,
}: SettingsDialogProps) {
  const platformValue = platform ?? 'win32';
  const [page, setPage] = useState<SettingsPage>(() => initialPage ?? lastSettingsPage);
  const [baseline, setBaseline] = useState<SettingsDraft>(() => createSettingsDraft(project.output, audio.audioSettings, recording.recordingPreferences, replayBufferDurationSeconds, streamServiceSettings));
  const [draft, setDraft] = useState<SettingsDraft>(() => createSettingsDraft(project.output, audio.audioSettings, recording.recordingPreferences, replayBufferDurationSeconds, streamServiceSettings));
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  useEffect(() => {
    lastSettingsPage = page;
  }, [page]);

  // Restore focus to whatever opened the dialog on unmount: Modal mounts only
  // while open (no open->false transition for Base UI's own restoration to
  // catch), the same situation advanced-audio-dialog.tsx handles this way.
  useEffect(() => () => {
    const opener = settingsOpenerRef.current;
    if (opener?.isConnected) opener.focus();
  }, [settingsOpenerRef]);

  // The recording folder has no text field of its own (only the Browse/Default
  // actions below, which already persist on the main-process side the moment
  // they resolve), so its result is mirrored into the draft rather than
  // buffered like every other field.
  useEffect(() => {
    const directory = recording.recordingPreferences.directory;
    setDraft((current) => (current.recordingPreferences.directory === directory ? current : { ...current, recordingPreferences: { ...current.recordingPreferences, directory } }));
    setBaseline((current) => (current.recordingPreferences.directory === directory ? current : { ...current, recordingPreferences: { ...current.recordingPreferences, directory } }));
  }, [recording.recordingPreferences.directory]);

  // `streamServiceSettings` often finishes its async load slightly after the
  // dialog opens; adopt it once, as long as the user hasn't started editing it.
  useEffect(() => {
    if (!streamServiceSettings) return;
    setDraft((current) => (current.streamServiceSettings ? current : { ...current, streamServiceSettings: cloneStreamServiceSettings(streamServiceSettings) }));
    setBaseline((current) => (current.streamServiceSettings ? current : { ...current, streamServiceSettings: cloneStreamServiceSettings(streamServiceSettings) }));
  }, [streamServiceSettings]);

  useEffect(() => {
    if (!streamDestinationsLocked || !streamServiceSettings) return;
    setDraft((current) => ({ ...current, streamServiceSettings: cloneStreamServiceSettings(streamServiceSettings) }));
    setBaseline((current) => ({ ...current, streamServiceSettings: cloneStreamServiceSettings(streamServiceSettings) }));
  }, [streamDestinationsLocked, streamServiceSettings]);

  const errors: SettingsDraftErrors = useMemo(() => validateSettingsDraft(draft, platformValue), [draft, platformValue]);
  const hasErrors = hasSettingsDraftErrors(errors);
  const dirty = useMemo(() => isSettingsDraftDirty(draft, baseline), [draft, baseline]);

  const updateOutput = (patch: Partial<StreamOutputConfiguration>) => {
    setDraft((current) => ({ ...current, output: { ...current.output, ...patch } }));
  };
  const updateAudioSettings = (patch: Partial<StreamAudioSettings>) => {
    setDraft((current) => ({ ...current, audioSettings: { ...current.audioSettings, ...patch } }));
  };
  const updateRecordingPreferences = (patch: Partial<StreamRecordingPreferences>) => {
    setDraft((current) => ({ ...current, recordingPreferences: { ...current.recordingPreferences, ...patch } }));
  };
  const updateStreamService = (patch: Partial<StreamServiceSettings>) => {
    if (streamDestinationsLocked) return;
    setDraft((current) => (current.streamServiceSettings ? { ...current, streamServiceSettings: { ...current.streamServiceSettings, ...patch } } : current));
  };
  const updateYoutubeDraft = (patch: Partial<YouTubeBroadcastDraft>) => {
    if (streamDestinationsLocked) return;
    setDraft((current) => (current.streamServiceSettings ? { ...current, streamServiceSettings: { ...current.streamServiceSettings, youtube: { ...current.streamServiceSettings.youtube, ...patch } } } : current));
  };
  const changeStreamService = (serviceId: StreamServiceId) => {
    const preset = getStreamService(serviceId);
    updateStreamService({ service: serviceId, serverId: preset.servers[0]?.id ?? '' });
  };

  const applyChanges = () => {
    const patches = applySettingsDraft(draft, baseline);
    if (patches.outputPatch) {
      const outputPatch = patches.outputPatch;
      setProjectValue((current) => ({ ...current, output: { ...current.output, ...outputPatch } }));
    }
    if (patches.audioSettingsPatch?.monitoringDeviceId !== undefined) {
      audio.onUpdateMonitoringDevice(patches.audioSettingsPatch.monitoringDeviceId);
    }
    if (patches.recordingPreferencesPatch?.filenameFormat !== undefined) {
      recording.onFilenameBlur(patches.recordingPreferencesPatch.filenameFormat);
    }
    if (patches.replayBufferDurationSeconds !== undefined) {
      setReplayBufferDurationSeconds(patches.replayBufferDurationSeconds);
    }
    if (patches.streamServiceSettings && !streamDestinationsLocked) {
      onSaveStreamServiceSettings?.(patches.streamServiceSettings);
    }
    setBaseline(draft);
  };

  const requestClose = () => {
    if (dirty) {
      setConfirmingDiscard(true);
      return;
    }
    onClose();
  };
  const handleOk = () => {
    if (hasErrors) return;
    applyChanges();
    onClose();
  };
  const keepEditing = () => setConfirmingDiscard(false);
  const confirmDiscard = () => {
    setConfirmingDiscard(false);
    onClose();
  };

  const selectPage = (next: SettingsPage) => {
    setPage(next);
    setConfirmingDiscard(false);
  };

  const renderPage = (id: SettingsPage) => {
    switch (id) {
      case 'general':
        return (
          <GeneralPage
            seconds={draft.replayBufferDurationSeconds}
            disabled={replayBufferStartedAt !== null}
            onChange={(seconds) => setDraft((current) => ({ ...current, replayBufferDurationSeconds: seconds }))}
          />
        );
      case 'stream':
        return draft.streamServiceSettings ? (
          <StreamPage
            settings={draft.streamServiceSettings}
            locked={streamDestinationsLocked}
            saveError={streamSettingsSaveError}
            onChangeService={changeStreamService}
            onUpdate={updateStreamService}
            onUpdateYoutube={updateYoutubeDraft}
          />
        ) : (
          <Banner tone="warning" size="sm">Stream service settings unavailable</Banner>
        );
      case 'output':
        return (
          <OutputPage
            output={draft.output}
            errors={errors}
            updateOutput={updateOutput}
            recording={recording}
            updateRecordingPreferences={updateRecordingPreferences}
            filenameFormat={draft.recordingPreferences.filenameFormat}
            recordingLocked={recordingStartedAt !== null || recordingFinalizing}
            replayBufferStartedAt={replayBufferStartedAt}
            videoEncoderOptions={videoEncoderOptions}
            systemVideoEncoder={systemVideoEncoder}
            platform={platformValue}
          />
        );
      case 'audio':
        return <AudioPage audio={audio} monitoringDeviceId={draft.audioSettings.monitoringDeviceId} updateAudio={updateAudioSettings} />;
      case 'video':
        return <VideoPage output={draft.output} errors={errors} updateOutput={updateOutput} />;
      case 'hotkeys':
        return <HotkeysPage project={project} hotkeys={hotkeys} />;
      case 'advanced':
        return <AdvancedPage onRemuxRecording={onRemuxRecording} />;
    }
  };

  return (
    <Modal
      open
      onClose={requestClose}


    ><Modal.Header><Modal.Title>Settings</Modal.Title></Modal.Header>
      <Tabs value={page} onValueChange={(next) => selectPage(next as SettingsPage)} orientation="vertical" variant="plain" className="settings-dialog-root">
        <Tabs.List className="settings-nav">
          {SETTINGS_PAGES.map((item) => <Tabs.Tab key={item.id} value={item.id}>{item.label}</Tabs.Tab>)}
        </Tabs.List>
        {SETTINGS_PAGES.map((item) => (
          <Tabs.Panel key={item.id} value={item.id} className="settings-content">
            {renderPage(item.id)}
          </Tabs.Panel>
        ))}
      </Tabs>
          <Modal.Footer>{confirmingDiscard ? (
        <div className="settings-dialog-footer">
          <span className="settings-discard-note label-xs text-tertiary">Discard unsaved changes?</span>
          <Button size="sm" onClick={keepEditing}>Keep Editing</Button>
          <Button size="sm" variant="danger" onClick={confirmDiscard}>Discard</Button>
        </div>
      ) : (
        <>
          <div className="settings-dialog-footer">
            <Button size="sm" onClick={requestClose}>Cancel</Button>
            <Button size="sm" variant="tinted" disabled={!dirty || hasErrors} onClick={applyChanges}>Apply</Button>
            <Button size="sm" variant="primary" disabled={hasErrors} onClick={handleOk}>OK</Button>
          </div>
        </>
      )}</Modal.Footer>
    </Modal>
  );
}

