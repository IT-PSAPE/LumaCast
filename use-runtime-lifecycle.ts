import { useCallback, useEffect } from 'react';
import { AudioMixerEngine } from '../../audio-mixer';
import { WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE } from '../../../shared/capture-audio';
import { listenForMediaStreamEnd } from '../../media-stream-ended';
import { type StreamSource } from '../../../shared/desktop-api';
import { friendlyError } from '../../shared/friendly-error';
import { getOriginSourceId, toRuntimeSource } from '../../source-runtime';
import { CaptureOperationCancelled, isCaptureOperationCancelled } from './capture-support';
import type { CaptureCore } from './capture-core';
import type { UseCaptureParams } from './use-capture';

/**
 * Attaching, replacing and stopping live media runtimes (streams plus their
 * audio routes), media-element audio connections and window-audio stripping.
 */
export function useRuntimeLifecycle(core: CaptureCore, params: UseCaptureParams) {
  const { setMediaPlaybackStates, setRuntimeRevision, mixer, ensureMixer, setMeterLevels, runtimes, runtimeSources, mediaElementConnectionOwners, applicationAudioInputs, applicationAudioSessions, noiseSuppressionFailures, captureSessionGeneration, programSourceIdsRef, retainedSourceIdsRef, hasRuntimeOwner, setSourceStatus, clearSourceStatus, desktopRestoreRef, committedAudioSettings, applyCommittedAudioSettings } = core;
  const { api, allSourcesRef, setActionError } = params;

  const connectMediaElement = useCallback(async (source: StreamSource, element: HTMLMediaElement) => {
    const generation = captureSessionGeneration.current;
    const runtimeSource = toRuntimeSource(source);
    const runtimeId = runtimeSource.id;
    if (!hasRuntimeOwner(runtimeId)) throw new CaptureOperationCancelled();
    const connectionOwner = Symbol(runtimeId);
    mediaElementConnectionOwners.current.set(runtimeId, connectionOwner);
    runtimeSources.current.set(runtimeId, runtimeSource);
    const isCurrentConnection = () => generation === captureSessionGeneration.current
      && mediaElementConnectionOwners.current.get(runtimeId) === connectionOwner
      && hasRuntimeOwner(runtimeId);
    const cleanUpOrphanedConnection = (audioMixer: AudioMixerEngine) => {
      if (mediaElementConnectionOwners.current.get(runtimeId) === connectionOwner && !hasRuntimeOwner(runtimeId)) {
        mediaElementConnectionOwners.current.delete(runtimeId);
      }
      if (mediaElementConnectionOwners.current.has(runtimeId)) return;
      audioMixer.remove(runtimeId);
      if (runtimeSources.current.get(runtimeId) === runtimeSource) runtimeSources.current.delete(runtimeId);
      if (!hasRuntimeOwner(runtimeId)) clearSourceStatus(runtimeId);
    };
    setSourceStatus(runtimeId, { state: 'starting' });
    const audioMixer = ensureMixer();
    try {
      const settingsAtCreation = committedAudioSettings(runtimeId);
      const routeAlreadyExists = audioMixer.sourceIds().includes(runtimeId);
      const routeSettings = routeAlreadyExists ? settingsAtCreation : { ...settingsAtCreation, programActive: false };
      const noiseSuppressionReady = await audioMixer.addMediaElement(runtimeId, element, routeSettings);
      if (!isCurrentConnection()) {
        cleanUpOrphanedConnection(audioMixer);
        throw new CaptureOperationCancelled();
      }
      if (!audioMixer.sourceIds().includes(runtimeId)) throw new Error('The audio route became unavailable while it was being connected.');
      const currentSettings = committedAudioSettings(runtimeId);
      if (!noiseSuppressionReady && currentSettings.audioFilters?.noiseSuppression) {
        if (!noiseSuppressionFailures.current.has(runtimeId)) setActionError('Neural noise suppression could not be started for this audio source.');
        noiseSuppressionFailures.current.add(runtimeId);
      }
      await applyCommittedAudioSettings(runtimeId, isCurrentConnection);
      if (!isCurrentConnection()) {
        cleanUpOrphanedConnection(audioMixer);
        throw new CaptureOperationCancelled();
      }
      const appliedSettings = committedAudioSettings(runtimeId);
      if ((appliedSettings.audioFilters?.noiseGate || appliedSettings.audioFilters?.expander)
        && audioMixer.setAudioFilters(runtimeId, appliedSettings.audioFilters) === false) {
        setActionError('Audio filters are unavailable in this audio runtime.');
      }
      await audioMixer.resume();
      if (!isCurrentConnection()) {
        cleanUpOrphanedConnection(audioMixer);
        throw new CaptureOperationCancelled();
      }
      setSourceStatus(runtimeId, { state: 'ready' });
      setMeterLevels((current) => ({ ...current, [runtimeId]: 0 }));
    } catch (error) {
      if (isCaptureOperationCancelled(error)) throw error;
      if (!isCurrentConnection()) {
        cleanUpOrphanedConnection(audioMixer);
        throw new CaptureOperationCancelled();
      }
      setSourceStatus(runtimeId, { state: 'unavailable', message: friendlyError(error) });
      setActionError(`Media audio could not be added: ${friendlyError(error)}`);
      throw error;
    }
  }, [applyCommittedAudioSettings, clearSourceStatus, committedAudioSettings, ensureMixer, hasRuntimeOwner, setActionError, setSourceStatus]);

  const onMediaPlaybackState = useCallback((sourceId: string, element: HTMLMediaElement | null) => {
    setMediaPlaybackStates((current) => {
      if (!element) {
        const next = { ...current };
        delete next[sourceId];
        return next;
      }
      return { ...current, [sourceId]: { paused: element.paused, ended: element.ended } };
    });
  }, []);

  const stopRuntimeRaw = useCallback((runtimeId: string, clearStatus = true, preserveNativeAudioInput = false) => {
    const stream = runtimes.current.get(runtimeId);
    // Remove ownership before stopping tracks so the resulting `ended` events
    // are not mistaken for an unexpected device disconnect.
    runtimes.current.delete(runtimeId);
    stream?.getTracks().forEach((track) => track.stop());
    const applicationAudioInput = applicationAudioInputs.current.get(runtimeId);
    if (applicationAudioInput && !preserveNativeAudioInput) {
      applicationAudioInputs.current.delete(runtimeId);
      applicationAudioSessions.current.delete(runtimeId);
      applicationAudioInput.close();
      void api.stopApplicationAudioCapture(runtimeId).catch(() => undefined);
    }
    mixer.current?.remove(runtimeId);
    runtimeSources.current.delete(runtimeId);
    noiseSuppressionFailures.current.delete(runtimeId);
    setMeterLevels((current) => { const next = { ...current }; delete next[runtimeId]; return next; });
    if (clearStatus) clearSourceStatus(runtimeId);
    setRuntimeRevision((value) => value + 1);
  }, [api, clearSourceStatus]);

  const attachRuntime = useCallback(async (source: StreamSource, stream: MediaStream, preserveNativeAudioInput = false) => {
    const generation = captureSessionGeneration.current;
    const runtimeSource = toRuntimeSource(source);
    const runtimeId = runtimeSource.id;
    const existing = runtimes.current.get(runtimeId);
    let suppressedWindowAudio = false;
    if (source.kind === 'window') {
      const unexpectedAudioTracks = stream.getAudioTracks().filter((track) => track.readyState === 'live');
      if (unexpectedAudioTracks.length > 0) {
        const videoTracks = stream.getVideoTracks();
        const overlapsExistingVideo = videoTracks.some((track) => existing?.getVideoTracks().includes(track));
        unexpectedAudioTracks.forEach((track) => track.stop());
        stream = new MediaStream(overlapsExistingVideo ? videoTracks.map((track) => track.clone()) : videoTracks);
        suppressedWindowAudio = true;
      }
    }
    runtimeSources.current.set(runtimeId, runtimeSource);
    const existingWindowAudio = runtimeSource.kind === 'window' && (
      (existing?.getAudioTracks().some((track) => track.readyState === 'live') ?? false)
      || applicationAudioInputs.current.has(runtimeId)
      || (mixer.current?.sourceIds().includes(runtimeId) ?? false)
    );
    suppressedWindowAudio ||= existingWindowAudio;
    const cameraAudioUpgrade = runtimeSource.kind === 'camera'
      && runtimeSource.captureAudioEnabled === true
      && existing?.getVideoTracks().some((track) => track.readyState === 'live') === true
      && !existing.getAudioTracks().some((track) => track.readyState === 'live')
      && stream.getVideoTracks().some((track) => track.readyState === 'live')
      && stream.getAudioTracks().some((track) => track.readyState === 'live');
    if (!preserveNativeAudioInput && !cameraAudioUpgrade && !existingWindowAudio
      && existing && existing !== stream && existing.getTracks().some((track) => track.readyState !== 'ended')) {
      stream.getTracks().forEach((track) => track.stop());
      if (suppressedWindowAudio) {
        const message = `${WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE} Video capture is still active.`;
        setSourceStatus(runtimeId, { state: 'warning', message });
        setActionError(message);
      } else {
        setSourceStatus(runtimeId, { state: 'ready' });
      }
      return;
    }
    if (existing && existing !== stream) {
      stopRuntimeRaw(runtimeId, false, preserveNativeAudioInput);
      runtimeSources.current.set(runtimeId, runtimeSource);
    }
    setSourceStatus(runtimeId, { state: 'starting' });
    runtimes.current.set(runtimeId, stream);
    setRuntimeRevision((value) => value + 1);
    let removeVideoTrackListeners: () => void = () => {};
    const clearEndedRuntime = () => {
      if (generation !== captureSessionGeneration.current
        || runtimes.current.get(runtimeId) !== stream
        || stream.getTracks().some((track) => track.readyState !== 'ended')) return false;
      removeVideoTrackListeners();
      runtimes.current.delete(runtimeId);
      mixer.current?.remove(runtimeId);
      const applicationAudioInput = applicationAudioInputs.current.get(runtimeId);
      if (applicationAudioInput) {
        applicationAudioInputs.current.delete(runtimeId);
        applicationAudioSessions.current.delete(runtimeId);
        applicationAudioInput.close();
        void api.stopApplicationAudioCapture(runtimeId).catch(() => undefined);
      }
      setMeterLevels((current) => { const next = { ...current }; delete next[runtimeId]; return next; });
      setSourceStatus(runtimeId, { state: 'unavailable', message: 'Capture ended.' });
      setActionError(`${runtimeSource.name} disconnected.`);
      setRuntimeRevision((value) => value + 1);
      if (runtimeSource.kind === 'display' || runtimeSource.kind === 'window') desktopRestoreRef.current(runtimeSource);
      return true;
    };
    const handleEnded = () => { clearEndedRuntime(); };
    const removeEndedListeners = listenForMediaStreamEnd(stream, handleEnded);
    if (runtimeSource.kind === 'display' || runtimeSource.kind === 'window') {
      const videoTracks = stream.getVideoTracks();
      const handleVideoEnded = () => {
        if (generation !== captureSessionGeneration.current || runtimes.current.get(runtimeId) !== stream
          || videoTracks.some((track) => track.readyState === 'live')
          || stream.getTracks().every((track) => track.readyState === 'ended')) return;
        removeEndedListeners();
        removeVideoTrackListeners();
        stopRuntimeRaw(runtimeId, false);
        setSourceStatus(runtimeId, { state: 'unavailable', message: 'Capture video ended.' });
        setActionError(`${runtimeSource.name} disconnected.`);
        desktopRestoreRef.current(runtimeSource);
      };
      for (const track of videoTracks) track.addEventListener('ended', handleVideoEnded);
      removeVideoTrackListeners = () => {
        for (const track of videoTracks) track.removeEventListener('ended', handleVideoEnded);
      };
    }
    if (stream.getTracks().length > 0 && stream.getTracks().every((track) => track.readyState === 'ended')) {
      handleEnded();
      removeEndedListeners();
      return;
    }
    if (stream.getAudioTracks().length > 0) {
      try {
        const audioMixer = ensureMixer();
        const settingsAtCreation = committedAudioSettings(runtimeId);
        const routeAlreadyExists = audioMixer.sourceIds().includes(runtimeId);
        const routeSettings = routeAlreadyExists ? settingsAtCreation : { ...settingsAtCreation, programActive: false };
        const noiseSuppressionReady = await audioMixer.add(runtimeId, stream, routeSettings);
        if (runtimes.current.get(runtimeId) !== stream) {
          removeEndedListeners();
          return;
        }
        if (generation !== captureSessionGeneration.current) {
          stopRuntimeRaw(runtimeId);
          removeEndedListeners();
          return;
        }
        if (stream.getTracks().every((track) => track.readyState === 'ended')) {
          handleEnded();
          removeEndedListeners();
          return;
        }
        const currentSettings = committedAudioSettings(runtimeId);
        if (!noiseSuppressionReady && currentSettings.audioFilters?.noiseSuppression) {
          if (!noiseSuppressionFailures.current.has(runtimeId)) setActionError('Neural noise suppression could not be started for this audio source.');
          noiseSuppressionFailures.current.add(runtimeId);
        }
        await applyCommittedAudioSettings(runtimeId);
        const appliedSettings = committedAudioSettings(runtimeId);
        if ((appliedSettings.audioFilters?.noiseGate || appliedSettings.audioFilters?.expander)
          && audioMixer.setAudioFilters(runtimeId, appliedSettings.audioFilters) === false) {
          setActionError('Audio filters are unavailable in this audio runtime.');
        }
        await audioMixer.resume();
        if (generation !== captureSessionGeneration.current || runtimes.current.get(runtimeId) !== stream) {
          removeEndedListeners();
          return;
        }
        if (stream.getTracks().length > 0 && stream.getTracks().every((track) => track.readyState === 'ended')) {
          if (runtimes.current.get(runtimeId) === stream) handleEnded();
          audioMixer.remove(runtimeId);
          removeEndedListeners();
          return;
        }
        setMeterLevels((current) => ({ ...current, [runtimeId]: 0 }));
      } catch (error) {
        if (generation !== captureSessionGeneration.current || runtimes.current.get(runtimeId) !== stream) {
          removeEndedListeners();
          return;
        }
        setActionError(`Audio source could not be added: ${friendlyError(error)}`);
      }
    }
    if (stream.getTracks().length > 0 && stream.getTracks().every((track) => track.readyState === 'ended')) {
      if (runtimes.current.get(runtimeId) === stream) handleEnded();
      mixer.current?.remove(runtimeId);
      removeEndedListeners();
      return;
    }
    if (suppressedWindowAudio) {
      const message = `${WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE} Video capture is still active.`;
      setSourceStatus(runtimeId, { state: 'warning', message });
      setActionError(message);
    } else {
      setSourceStatus(runtimeId, { state: 'ready' });
    }
  }, [api, applyCommittedAudioSettings, committedAudioSettings, ensureMixer, setActionError, setSourceStatus, stopRuntimeRaw]);

  const stripUnsupportedWindowAudio = useCallback(async (source: StreamSource) => {
    if (source.kind !== 'window') return false;
    const runtimeId = toRuntimeSource(source).id;
    const stream = runtimes.current.get(runtimeId);
    const liveVideoTracks = stream?.getVideoTracks().filter((track) => track.readyState === 'live') ?? [];
    const hasLiveAudio = stream?.getAudioTracks().some((track) => track.readyState === 'live') ?? false;
    const hasNativeAudio = applicationAudioInputs.current.has(runtimeId);
    const hasAudioRoute = mixer.current?.sourceIds().includes(runtimeId) ?? false;
    if (!hasLiveAudio && !hasNativeAudio && !hasAudioRoute) return false;

    const videoOnlyStream = liveVideoTracks.length > 0
      ? new MediaStream(liveVideoTracks.map((track) => track.clone()))
      : null;
    stopRuntimeRaw(runtimeId, false);
    if (videoOnlyStream) await attachRuntime(source, videoOnlyStream);
    const message = videoOnlyStream
      ? `${WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE} Video capture is still active.`
      : WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE;
    setSourceStatus(runtimeId, { state: 'warning', message });
    setActionError(message);
    return true;
  }, [attachRuntime, setActionError, setSourceStatus, stopRuntimeRaw]);

  const stopRuntime = useCallback((sourceId: string) => {
    const candidates = [...runtimes.current.keys()].filter((runtimeId) => {
      const source = runtimeSources.current.get(runtimeId) ?? allSourcesRef.current.find((item) => item.id === runtimeId);
      return runtimeId === sourceId || (source ? getOriginSourceId(source) === sourceId : false);
    });
    const programOwnedIds = new Set<string>([
      ...programSourceIdsRef.current,
      ...retainedSourceIdsRef.current,
    ]);
    const mergedOwnerIds = new Set(allSourcesRef.current.map((source) => source.id));
    for (const runtimeId of candidates) {
      if (programOwnedIds.has(runtimeId) || mergedOwnerIds.has(runtimeId)) continue;
      stopRuntimeRaw(runtimeId);
    }
  }, [allSourcesRef, stopRuntimeRaw]);

  return { connectMediaElement, onMediaPlaybackState, stopRuntimeRaw, attachRuntime, stripUnsupportedWindowAudio, stopRuntime };
}

export type RuntimeLifecycle = ReturnType<typeof useRuntimeLifecycle>;

/** Keeps mixer route settings in step with the committed project and releases runtimes whose sources were removed. */
export function useRuntimeOwnershipSync(
  core: CaptureCore,
  params: UseCaptureParams,
  deps: Pick<RuntimeLifecycle, 'stopRuntimeRaw'>,
) {
  const { mixer, runtimes, runtimeSources, previouslyOwnedRuntimeIds, releaseRuntimeOwnership, applyCommittedAudioSettings } = core;
  const { allSources, programProject, programSourceIds, programSourceOriginIds } = params;
  const { stopRuntimeRaw } = deps;
  useEffect(() => {
    const routeIds = new Set([...allSources.map((source) => source.id), ...(mixer.current?.sourceIds() ?? [])]);
    for (const source of allSources) runtimeSources.current.set(source.id, source);
    for (const runtimeId of routeIds) void applyCommittedAudioSettings(runtimeId);
  }, [allSources, applyCommittedAudioSettings, programProject, programSourceIds, programSourceOriginIds]);

  useEffect(() => {
    const currentOwnerIds = new Set(allSources.map((source) => source.id));
    const retainedIds = new Set<string>([
      ...programSourceIds,
      ...(params.retainedSourceIds ?? []),
    ]);
    for (const source of allSources) {
      runtimeSources.current.set(source.id, source);
      previouslyOwnedRuntimeIds.current.add(source.id);
    }
    for (const runtimeId of previouslyOwnedRuntimeIds.current) {
      if (currentOwnerIds.has(runtimeId) || retainedIds.has(runtimeId)) continue;
      releaseRuntimeOwnership(runtimeId);
      if (runtimes.current.has(runtimeId) || mixer.current?.sourceIds().includes(runtimeId)) stopRuntimeRaw(runtimeId);
      previouslyOwnedRuntimeIds.current.delete(runtimeId);
    }
  }, [allSources, params.retainedSourceIds, programProject, programSourceIds, releaseRuntimeOwnership, stopRuntimeRaw]);
}
