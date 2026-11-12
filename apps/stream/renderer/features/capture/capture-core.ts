import type { ApplicationAudioConsumer } from '../../../shared/application-audio-transport';
import { useCallback, useRef, useState } from 'react';
import { flattenSourceNodes } from '../../../shared/source-tree';
import type { StreamProject, StreamSource } from '../../../shared/desktop-api';
import { friendlyError } from '../../shared/friendly-error';
import { getOriginSourceId, getSourceRuntimeId, type RuntimeSource } from '../../source/source-runtime';
import { DEFAULT_AUDIO_FILTERS } from '../../shared/source-factory';
import { getVisibleSourceIdsForScenes } from '../../../shared/scene-reference-graph';
import { useAudioMixer } from './use-audio-mixer';
import { useInputDevices } from './use-input-devices';
import { committedAudioSettingsFor, committedSourceFor, createKeyedLock, type SourceStatus } from './capture-support';
import type { ApplicationAudioInput, UseCaptureParams } from './use-capture';

/**
 * Shared capture state: the runtime/mixer/ownership refs and status helpers that
 * every capture hook reads and mutates. Created once per `useCapture` call and
 * passed to the focused hooks (lifecycle, native audio, desktop picker/restore,
 * input restore) so they coordinate through one set of refs instead of closures.
 */
export function useCaptureCore(params: UseCaptureParams) {
  const { api, projectRef, allSourcesRef, programProject, programSourceIds, programSourceOriginIds, setActionError, updateSource } = params;
  const manualCaptureRevision = useRef(0);
  const desktopRestoreQueue = useRef<Promise<void>>(Promise.resolve());
  const captureAudioApplicationRequest = useRef(0);
  const [sourceStatuses, setSourceStatuses] = useState<Record<string, SourceStatus>>({});
  const [mediaPlaybackStates, setMediaPlaybackStates] = useState<Record<string, { paused: boolean; ended: boolean }>>({});
  const [runtimeRevision, setRuntimeRevision] = useState(0);

  const { mixer, ensureMixer, releaseMixer, audioSettings, audioOutputDevices, audioSettingsError, updateMonitoringDevice, refreshAudioOutputDevices, meterLevels, setMeterLevels } = useAudioMixer(api);
  const inputRestoreAttempts = useRef(new Set<string>());
  const { inputDeviceOptions, setInputDeviceOptions, inputDeviceRevision } = useInputDevices(() => inputRestoreAttempts.current.clear());

  const runtimes = useRef(new Map<string, MediaStream>());
  const runtimeSources = useRef(new Map<string, RuntimeSource>());
  const mediaElementConnectionOwners = useRef(new Map<string, symbol>());
  const previouslyOwnedRuntimeIds = useRef(new Set<string>());
  const runtimeOwnershipEpochs = useRef(new Map<string, number>());
  const applicationAudioInputs = useRef(new Map<string, ApplicationAudioInput>());
  const audioConsumer = useRef<ApplicationAudioConsumer>(async () => false);
  const applicationAudioSessions = useRef(new Map<string, { pid: number; path: string }>());
  const nativeAudioStartupFailures = useRef(new WeakMap<ApplicationAudioInput, string>());
  const inputRestoreInFlight = useRef(new Set<string>());
  const noiseSuppressionFailures = useRef(new Set<string>());
  const restoreBlockedProject = useRef<StreamProject | null>(null);
  const captureSessionGeneration = useRef(0);
  const programProjectRef = useRef(programProject);
  const programSourceIdsRef = useRef(programSourceIds);
  const programSourceOriginIdsRef = useRef(programSourceOriginIds);
  const retainedSourceIdsRef = useRef(params.retainedSourceIds ?? new Set<string>());
  programProjectRef.current = programProject;
  programSourceIdsRef.current = programSourceIds;
  programSourceOriginIdsRef.current = programSourceOriginIds;
  retainedSourceIdsRef.current = params.retainedSourceIds ?? new Set<string>();

  const hasRuntimeOwner = useCallback((runtimeId: string) => allSourcesRef.current.some((source) => source.id === runtimeId)
    || programSourceIdsRef.current.has(runtimeId)
    || retainedSourceIdsRef.current.has(runtimeId), [allSourcesRef]);
  const isVisibleInDraft = useCallback((source: StreamSource) => {
    const draft = projectRef.current;
    if (!draft) return false;
    const visibleIds = getVisibleSourceIdsForScenes(draft.scenes, draft.scenes.map((scene) => scene.id));
    return visibleIds.has(getSourceRuntimeId(source));
  }, [projectRef]);

  const withNativeCaptureLock = useRef(createKeyedLock()).current;

  const findSourceByOrigin = useCallback((sourceId: string, kind?: StreamSource['kind']) => {
    const draftSource = projectRef.current?.scenes
      .flatMap((scene) => flattenSourceNodes(scene.sources))
      .find((source) => getOriginSourceId(source) === sourceId && (!kind || source.kind === kind));
    if (draftSource) return draftSource;
    return allSourcesRef.current.find((source) => getOriginSourceId(source) === sourceId && (!kind || source.kind === kind));
  }, [allSourcesRef, projectRef]);

  const setSourceStatus = useCallback((runtimeId: string, status: SourceStatus) => {
    setSourceStatuses((current) => ({ ...current, [runtimeId]: status }));
  }, []);

  const clearSourceStatus = useCallback((runtimeId: string) => {
    setSourceStatuses((current) => {
      if (!(runtimeId in current)) return current;
      const next = { ...current };
      delete next[runtimeId];
      return next;
    });
  }, []);

  const reportCameraAudioFailure = useCallback((runtimeId: string, error: unknown) => {
    const message = `Camera sound could not be captured. Video remains active: ${friendlyError(error)}`;
    setSourceStatus(runtimeId, { state: 'warning', message });
    setActionError(message);
  }, [setActionError, setSourceStatus]);

  const desktopRestoreAttempts = useRef(new Map<string, { signature: string; attempts: number; inFlight: boolean; ownershipEpoch: number }>());
  const desktopRestoreRef = useRef<(source: RuntimeSource) => void>(() => undefined);
  const releaseRuntimeOwnership = useCallback((runtimeId: string) => {
    runtimeOwnershipEpochs.current.set(runtimeId, (runtimeOwnershipEpochs.current.get(runtimeId) ?? 0) + 1);
    mediaElementConnectionOwners.current.delete(runtimeId);
    desktopRestoreAttempts.current.delete(runtimeId);
    const inputAttemptPrefix = `${runtimeId}:`;
    for (const key of inputRestoreAttempts.current) {
      if (key.startsWith(inputAttemptPrefix)) inputRestoreAttempts.current.delete(key);
    }
  }, []);

  const committedSource = useCallback((runtimeId: string): StreamSource | undefined =>
    committedSourceFor(programProjectRef.current, programSourceOriginIdsRef.current, runtimeId), []);

  const committedAudioSettings = useCallback((runtimeId: string) =>
    committedAudioSettingsFor(committedSource(runtimeId), programSourceIdsRef.current.has(runtimeId)), [committedSource]);

  const applyCommittedAudioSettings = useCallback(async (runtimeId: string, isCurrent: () => boolean = () => true) => {
    const audioMixer = mixer.current;
    if (!audioMixer) return;
    const settings = committedAudioSettings(runtimeId);
    audioMixer.setSettings(runtimeId, settings);
    audioMixer.setBalance(runtimeId, settings.balance);
    audioMixer.setProgramActive(runtimeId, settings.programActive);
    audioMixer.setAudioMonitoring(runtimeId, settings.audioMonitoring);
    audioMixer.setAudioTracks(runtimeId, settings.audioTracks);
    audioMixer.setAudioFilters(runtimeId, settings.audioFilters);
    if (!settings.audioFilters?.noiseSuppression) {
      noiseSuppressionFailures.current.delete(runtimeId);
      await audioMixer.setNoiseSuppression(runtimeId, false);
      return;
    }
    if (noiseSuppressionFailures.current.has(runtimeId) || !audioMixer.sourceIds().includes(runtimeId)) return;
    const ready = await audioMixer.setNoiseSuppression(runtimeId, true);
    if (isCurrent() && !ready && !noiseSuppressionFailures.current.has(runtimeId)) {
      noiseSuppressionFailures.current.add(runtimeId);
      setActionError('Neural noise suppression could not be started for this audio source.');
    }
  }, [committedAudioSettings, mixer, setActionError]);

  const clearNoiseSuppressionPreference = useCallback((sourceId: string) => {
    const source = runtimeSources.current.get(sourceId) ?? allSourcesRef.current.find((candidate) => candidate.id === sourceId);
    const originSourceId = source ? getOriginSourceId(source) : sourceId;
    updateSource(originSourceId, (current) => ({ ...current, audioFilters: { ...DEFAULT_AUDIO_FILTERS, ...current.audioFilters, noiseSuppression: false } }));
  }, [allSourcesRef, updateSource]);

  return {
    manualCaptureRevision, desktopRestoreQueue, captureAudioApplicationRequest, sourceStatuses,
    setSourceStatuses, mediaPlaybackStates, setMediaPlaybackStates, runtimeRevision,
    setRuntimeRevision, mixer, ensureMixer, releaseMixer,
    audioSettings, audioOutputDevices, audioSettingsError, updateMonitoringDevice,
    refreshAudioOutputDevices, meterLevels, setMeterLevels, inputRestoreAttempts,
    inputDeviceOptions, setInputDeviceOptions, inputDeviceRevision, runtimes,
    runtimeSources, mediaElementConnectionOwners, previouslyOwnedRuntimeIds, runtimeOwnershipEpochs,
    applicationAudioInputs, audioConsumer, applicationAudioSessions, nativeAudioStartupFailures,
    inputRestoreInFlight, noiseSuppressionFailures, restoreBlockedProject, captureSessionGeneration,
    programSourceIdsRef, retainedSourceIdsRef, hasRuntimeOwner, isVisibleInDraft,
    withNativeCaptureLock, findSourceByOrigin, setSourceStatus, clearSourceStatus,
    reportCameraAudioFailure, desktopRestoreAttempts, desktopRestoreRef, releaseRuntimeOwnership,
    committedAudioSettings, applyCommittedAudioSettings, clearNoiseSuppressionPreference,
  };
}

export type CaptureCore = ReturnType<typeof useCaptureCore>;
