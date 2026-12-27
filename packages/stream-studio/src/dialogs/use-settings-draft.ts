import { useEffect, useMemo, useRef, useState } from 'react';
import { type StreamAudioSettings, type StreamOutputConfiguration, type StreamPlatform, type StreamProject, type StreamRecordingPreferences, } from '@lumacast/stream-model';
import { applySettingsDraft, createSettingsDraft, hasSettingsDraftErrors, isSettingsDraftDirty, validateSettingsDraft, type SettingsDraft, type SettingsDraftErrors } from './settings-draft';

/** The live values a draft starts from and stays in step with. */
export interface SettingsDraftSource {
  output: StreamOutputConfiguration;
  audioSettings: StreamAudioSettings;
  recordingPreferences: StreamRecordingPreferences;
  replayBufferDurationSeconds: number;
  platform: StreamPlatform;
}

/** Where a draft's changed groups go when it is applied. Only groups that changed are called. */
export interface SettingsDraftCommit {
  setProjectValue: (update: (current: StreamProject) => StreamProject) => void;
  onUpdateMonitoringDevice: (deviceId: string) => void | Promise<void>;
  onFilenameBlur: (filenameFormat: string) => void | Promise<void>;
  setReplayBufferDurationSeconds: (seconds: number) => void;
}

export interface SettingsDraftController {
  draft: SettingsDraft;
  setDraft: (update: (current: SettingsDraft) => SettingsDraft) => void;
  errors: SettingsDraftErrors;
  hasErrors: boolean;
  dirty: boolean;
  hasValidChanges: boolean;
  updateOutput: (patch: Partial<StreamOutputConfiguration>) => void;
  updateAudioSettings: (patch: Partial<StreamAudioSettings>) => void;
  updateRecordingPreferences: (patch: Partial<StreamRecordingPreferences>) => void;
  /** Commits valid fields and keeps invalid fields in the draft for correction. */
  apply: () => void;
  /** Applies the draft synchronously and waits for its pending saves, retrying earlier failures. */
  flush: () => Promise<void>;
}

interface DraftSave {
  run: () => void | Promise<void>;
  promise: Promise<void>;
  failed: boolean;
}

function sameFieldValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }
  return left === right;
}

/** Follow changes to live values without replacing fields the operator is editing. */
function syncFields<T extends object>(draft: T, baseline: T, previous: T, next: T): [T, T] {
  let nextDraft = draft;
  let nextBaseline = baseline;
  for (const key of Object.keys(next) as Array<keyof T>) {
    if (sameFieldValue(previous[key], next[key])) continue;
    if (sameFieldValue(draft[key], baseline[key])) nextDraft = { ...nextDraft, [key]: next[key] };
    nextBaseline = { ...nextBaseline, [key]: next[key] };
  }
  return [nextDraft, nextBaseline];
}

/**
 * The buffered edit model behind the Settings dialog and the Stream settings pages: a draft taken from the live
 * project, audio and recording state, field validation, and an `apply` that commits only the groups that changed.
 */
export function useSettingsDraft(source: SettingsDraftSource, commit: SettingsDraftCommit): SettingsDraftController {
  const { output, audioSettings, recordingPreferences, replayBufferDurationSeconds, platform } = source;
  const [baseline, setBaseline] = useState<SettingsDraft>(() => createSettingsDraft(output, audioSettings, recordingPreferences, replayBufferDurationSeconds));
  const [draft, setDraft] = useState<SettingsDraft>(() => createSettingsDraft(output, audioSettings, recordingPreferences, replayBufferDurationSeconds));
  const previousSource = useRef(source);
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  const pendingSaves = useRef(new Map<string, DraftSave>());

  const saveGroup = (group: string, run: DraftSave['run']) => {
    const previous = pendingSaves.current.get(group);
    let operation: Promise<void>;
    try {
      operation = previous ? previous.promise.catch(() => undefined).then(run) : Promise.resolve(run());
    } catch (error) {
      operation = Promise.reject(error);
    }
    const save: DraftSave = { run, promise: Promise.resolve(), failed: false };
    save.promise = operation.then(() => {
      if (pendingSaves.current.get(group) === save) pendingSaves.current.delete(group);
    }, (error: unknown) => {
      save.failed = true;
      throw error;
    });
    pendingSaves.current.set(group, save);
    // A failed save remains available for a later flush without an unhandled rejection.
    void save.promise.catch(() => undefined);
  };

  // Settings can arrive after the page mounts. Adopt live changes for fields
  // that have not been edited locally, including the recording directory.
  useEffect(() => {
    const previous = previousSource.current;
    previousSource.current = source;
    let nextDraft = draft;
    let nextBaseline = baseline;
    const [nextOutput, outputBase] = syncFields(draft.output, baseline.output, previous.output, output);
    const [nextAudio, audioBase] = syncFields(draft.audioSettings, baseline.audioSettings, previous.audioSettings, audioSettings);
    const [nextRecording, recordingBase] = syncFields(draft.recordingPreferences, baseline.recordingPreferences, previous.recordingPreferences, recordingPreferences);
    if (nextOutput !== draft.output || nextAudio !== draft.audioSettings || nextRecording !== draft.recordingPreferences) {
      nextDraft = { ...nextDraft, output: nextOutput, audioSettings: nextAudio, recordingPreferences: nextRecording };
    }
    if (outputBase !== baseline.output || audioBase !== baseline.audioSettings || recordingBase !== baseline.recordingPreferences) {
      nextBaseline = { ...nextBaseline, output: outputBase, audioSettings: audioBase, recordingPreferences: recordingBase };
    }
    if (previous.replayBufferDurationSeconds !== replayBufferDurationSeconds) {
      if (draft.replayBufferDurationSeconds === baseline.replayBufferDurationSeconds) nextDraft = { ...nextDraft, replayBufferDurationSeconds };
      nextBaseline = { ...nextBaseline, replayBufferDurationSeconds };
    }
    if (nextDraft !== draft) setDraft(nextDraft);
    if (nextBaseline !== baseline) setBaseline(nextBaseline);
  }, [source, draft, baseline, replayBufferDurationSeconds, output, audioSettings, recordingPreferences]);

  const errors = useMemo(() => validateSettingsDraft(draft, platform), [draft, platform]);
  const hasErrors = hasSettingsDraftErrors(errors);
  const dirty = useMemo(() => isSettingsDraftDirty(draft, baseline), [draft, baseline]);
  const validDraft = useMemo(() => {
    const next = { ...draft, output: { ...draft.output }, recordingPreferences: { ...draft.recordingPreferences } };
    for (const field of Object.keys(errors) as Array<keyof SettingsDraftErrors>) {
      if (field === 'recordingFilenameFormat') next.recordingPreferences.filenameFormat = baseline.recordingPreferences.filenameFormat;
      else Object.assign(next.output, { [field]: baseline.output[field] });
    }
    // Encoder selections and their rate controls must stay together.
    if (errors.streamVideoEncoder) next.output.streamRateControl = baseline.output.streamRateControl;
    if (errors.recordingVideoEncoder) next.output.recordingRateControl = baseline.output.recordingRateControl;
    return next;
  }, [draft, baseline, errors]);
  const hasValidChanges = useMemo(() => isSettingsDraftDirty(validDraft, baseline), [validDraft, baseline]);

  const updateOutput = (patch: Partial<StreamOutputConfiguration>) => {
    setDraft((current) => ({ ...current, output: { ...current.output, ...patch } }));
  };
  const updateAudioSettings = (patch: Partial<StreamAudioSettings>) => {
    setDraft((current) => ({ ...current, audioSettings: { ...current.audioSettings, ...patch } }));
  };
  const updateRecordingPreferences = (patch: Partial<StreamRecordingPreferences>) => {
    setDraft((current) => ({ ...current, recordingPreferences: { ...current.recordingPreferences, ...patch } }));
  };
  const apply = () => {
    const patches = applySettingsDraft(validDraft, baselineRef.current);
    if (Object.keys(patches).length === 0) return;
    baselineRef.current = validDraft;
    if (patches.outputPatch) {
      const outputPatch = patches.outputPatch;
      commit.setProjectValue((current) => ({ ...current, output: { ...current.output, ...outputPatch } }));
    }
    if (patches.audioSettingsPatch?.monitoringDeviceId !== undefined) {
      const deviceId = patches.audioSettingsPatch.monitoringDeviceId;
      saveGroup('audio', () => commit.onUpdateMonitoringDevice(deviceId));
    }
    if (patches.recordingPreferencesPatch?.filenameFormat !== undefined) {
      const filenameFormat = patches.recordingPreferencesPatch.filenameFormat;
      saveGroup('recording', () => commit.onFilenameBlur(filenameFormat));
    }
    if (patches.replayBufferDurationSeconds !== undefined) {
      commit.setReplayBufferDurationSeconds(patches.replayBufferDurationSeconds);
    }
    setBaseline(validDraft);
  };

  const flush = async () => {
    apply();
    while (pendingSaves.current.size) {
      const saves = [...pendingSaves.current.entries()];
      for (const [group, save] of saves) {
        if (save.failed && pendingSaves.current.get(group) === save) saveGroup(group, save.run);
      }
      await Promise.all([...pendingSaves.current.values()].map((save) => save.promise));
    }
  };

  return {
    draft, setDraft, errors, hasErrors, dirty, hasValidChanges,
    updateOutput, updateAudioSettings, updateRecordingPreferences,
    apply, flush,
  };
}
