import { useEffect, useMemo, useState } from 'react';
import { getStreamService, type StreamAudioSettings, type StreamOutputConfiguration, type StreamPlatform, type StreamProject, type StreamRecordingPreferences, type StreamServiceId, type StreamServiceSettings, type YouTubeBroadcastDraft } from '@lumacast/stream-model';
import { applySettingsDraft, cloneStreamServiceSettings, createSettingsDraft, hasSettingsDraftErrors, isSettingsDraftDirty, validateSettingsDraft, type SettingsDraft, type SettingsDraftErrors } from './settings-draft';

/** The live values a draft starts from and stays in step with. */
export interface SettingsDraftSource {
  output: StreamOutputConfiguration;
  audioSettings: StreamAudioSettings;
  recordingPreferences: StreamRecordingPreferences;
  replayBufferDurationSeconds: number;
  streamServiceSettings?: StreamServiceSettings;
  /** The stream service in the draft cannot change: its output is running. */
  streamLocked: boolean;
  platform: StreamPlatform;
}

/** Where a draft's changed groups go when it is applied. Only groups that changed are called. */
export interface SettingsDraftCommit {
  setProjectValue: (update: (current: StreamProject) => StreamProject) => void;
  onUpdateMonitoringDevice: (deviceId: string) => void;
  onFilenameBlur: (filenameFormat: string) => void;
  setReplayBufferDurationSeconds: (seconds: number) => void;
  onSaveStreamServiceSettings?: (settings: StreamServiceSettings) => void;
}

export interface SettingsDraftController {
  draft: SettingsDraft;
  setDraft: (update: (current: SettingsDraft) => SettingsDraft) => void;
  errors: SettingsDraftErrors;
  hasErrors: boolean;
  dirty: boolean;
  updateOutput: (patch: Partial<StreamOutputConfiguration>) => void;
  updateAudioSettings: (patch: Partial<StreamAudioSettings>) => void;
  updateRecordingPreferences: (patch: Partial<StreamRecordingPreferences>) => void;
  updateStreamService: (patch: Partial<StreamServiceSettings>) => void;
  updateYoutubeDraft: (patch: Partial<YouTubeBroadcastDraft>) => void;
  changeStreamService: (serviceId: StreamServiceId) => void;
  /** Hands every changed group to `commit` and takes the draft as the new baseline. */
  apply: () => void;
}

/**
 * The buffered edit model behind the Settings dialog and the Stream settings pages: a draft taken from the live
 * project, audio, recording and stream-service state, field validation, and an `apply` that commits only the groups
 * that changed.
 */
export function useSettingsDraft(source: SettingsDraftSource, commit: SettingsDraftCommit): SettingsDraftController {
  const { output, audioSettings, recordingPreferences, replayBufferDurationSeconds, streamServiceSettings, streamLocked, platform } = source;
  const [baseline, setBaseline] = useState<SettingsDraft>(() => createSettingsDraft(output, audioSettings, recordingPreferences, replayBufferDurationSeconds, streamServiceSettings));
  const [draft, setDraft] = useState<SettingsDraft>(() => createSettingsDraft(output, audioSettings, recordingPreferences, replayBufferDurationSeconds, streamServiceSettings));

  // The recording folder has no text field of its own (only the Browse/Default
  // actions, which already persist on the main-process side the moment they
  // resolve), so its result is mirrored into the draft rather than buffered
  // like every other field.
  const directory = recordingPreferences.directory;
  useEffect(() => {
    setDraft((current) => (current.recordingPreferences.directory === directory ? current : { ...current, recordingPreferences: { ...current.recordingPreferences, directory } }));
    setBaseline((current) => (current.recordingPreferences.directory === directory ? current : { ...current, recordingPreferences: { ...current.recordingPreferences, directory } }));
  }, [directory]);

  // `streamServiceSettings` often finishes its async load slightly after the
  // draft is created; adopt it once, as long as the user hasn't started editing it.
  useEffect(() => {
    if (!streamServiceSettings) return;
    setDraft((current) => (current.streamServiceSettings ? current : { ...current, streamServiceSettings: cloneStreamServiceSettings(streamServiceSettings) }));
    setBaseline((current) => (current.streamServiceSettings ? current : { ...current, streamServiceSettings: cloneStreamServiceSettings(streamServiceSettings) }));
  }, [streamServiceSettings]);

  useEffect(() => {
    if (!streamLocked || !streamServiceSettings) return;
    setDraft((current) => ({ ...current, streamServiceSettings: cloneStreamServiceSettings(streamServiceSettings) }));
    setBaseline((current) => ({ ...current, streamServiceSettings: cloneStreamServiceSettings(streamServiceSettings) }));
  }, [streamLocked, streamServiceSettings]);

  const errors = useMemo(() => validateSettingsDraft(draft, platform), [draft, platform]);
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
    if (streamLocked) return;
    setDraft((current) => (current.streamServiceSettings ? { ...current, streamServiceSettings: { ...current.streamServiceSettings, ...patch } } : current));
  };
  const updateYoutubeDraft = (patch: Partial<YouTubeBroadcastDraft>) => {
    if (streamLocked) return;
    setDraft((current) => (current.streamServiceSettings ? { ...current, streamServiceSettings: { ...current.streamServiceSettings, youtube: { ...current.streamServiceSettings.youtube, ...patch } } } : current));
  };
  const changeStreamService = (serviceId: StreamServiceId) => {
    const preset = getStreamService(serviceId);
    updateStreamService({ service: serviceId, serverId: preset.servers[0]?.id ?? '' });
  };

  const apply = () => {
    const patches = applySettingsDraft(draft, baseline);
    if (patches.outputPatch) {
      const outputPatch = patches.outputPatch;
      commit.setProjectValue((current) => ({ ...current, output: { ...current.output, ...outputPatch } }));
    }
    if (patches.audioSettingsPatch?.monitoringDeviceId !== undefined) {
      commit.onUpdateMonitoringDevice(patches.audioSettingsPatch.monitoringDeviceId);
    }
    if (patches.recordingPreferencesPatch?.filenameFormat !== undefined) {
      commit.onFilenameBlur(patches.recordingPreferencesPatch.filenameFormat);
    }
    if (patches.replayBufferDurationSeconds !== undefined) {
      commit.setReplayBufferDurationSeconds(patches.replayBufferDurationSeconds);
    }
    if (patches.streamServiceSettings && !streamLocked) {
      commit.onSaveStreamServiceSettings?.(patches.streamServiceSettings);
    }
    setBaseline(draft);
  };

  return {
    draft, setDraft, errors, hasErrors, dirty,
    updateOutput, updateAudioSettings, updateRecordingPreferences, updateStreamService, updateYoutubeDraft, changeStreamService,
    apply,
  };
}
