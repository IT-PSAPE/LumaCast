import { useCallback, useEffect } from 'react';
import { SILENT_LEVEL } from '../../audio/audio-meter-model';
import { AudioMixerEngine } from '../../audio/audio-mixer';
import { WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE } from '@lumacast/stream-model';
import { listenForMediaStreamEnd } from './media-stream-ended';
import type { StreamSource } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { getOriginSourceId, toRuntimeSource } from '../../source/source-runtime';
import { CaptureOperationCancelled, isCaptureOperationCancelled } from './capture-support';
import { attachedRuntimeStatus, hasStreamEnded, isCameraAudioUpgrade, shouldDiscardIncomingStream, stripWindowStreamAudio } from './runtime-attach-steps';
import type { CaptureCore } from './capture-core';
import type { UseCaptureParams } from './use-capture';

/**
 * Attaching, replacing and stopping live media runtimes (streams plus their
 * audio routes), media-element audio connections and window-audio stripping.
 */
export function useRuntimeLifecycle(core: CaptureCore, params: UseCaptureParams) {
  const { setMediaPlaybackStates, setRuntimeRevision, mixer, ensureMixer, setMeterLevels, runtimes, runtimeSources, mediaElementConnectionOwners, applicationAudioInputs, applicationAudioSessions, noiseSuppressionFailures, captureSessionGeneration, programSourceIdsRef, retainedSourceIdsRef, hasRuntimeOwner, setSourceStatus, clearSourceStatus, desktopRestoreRef, committedAudioSettings, applyCommittedAudioSettings } = core;
  const { api, allSourcesRef, setActionError } = params;

  /** Surfaces a missing noise-suppression worklet and unavailable gate/expander filters once the route's settings are applied. */
  const reportRouteFilterIssues = useCallback((runtimeId: string, noiseSuppressionReady: boolean) => {
    const currentSettings = committedAudioSettings(runtimeId);
    if (!noiseSuppressionReady && currentSettings.audioFilters?.noiseSuppression) {
      if (!noiseSuppressionFailures.current.has(runtimeId)) setActionError('Neural noise suppression could not be started for this audio source.');
      noiseSuppressionFailures.current.add(runtimeId);
    }
  }, [committedAudioSettings, noiseSuppressionFailures, setActionError]);

  const reportUnavailableFilters = useCallback((runtimeId: string, audioMixer: AudioMixerEngine) => {
    const appliedSettings = committedAudioSettings(runtimeId);
    if ((appliedSettings.audioFilters?.noiseGate || appliedSettings.audioFilters?.expander)
      && audioMixer.setAudioFilters(runtimeId, appliedSettings.audioFilters) === false) {
      setActionError('Audio filters are unavailable in this audio runtime.');
    }
  }, [committedAudioSettings, setActionError]);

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
      reportRouteFilterIssues(runtimeId, noiseSuppressionReady);
      await applyCommittedAudioSettings(runtimeId, isCurrentConnection);
      if (!isCurrentConnection()) {
        cleanUpOrphanedConnection(audioMixer);
        throw new CaptureOperationCancelled();
      }
      reportUnavailableFilters(runtimeId, audioMixer);
      await audioMixer.resume();
      if (!isCurrentConnection()) {
        cleanUpOrphanedConnection(audioMixer);
        throw new CaptureOperationCancelled();
      }
      setSourceStatus(runtimeId, { state: 'ready' });
      setMeterLevels((current) => ({ ...current, [runtimeId]: SILENT_LEVEL }));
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
  }, [applyCommittedAudioSettings, captureSessionGeneration, clearSourceStatus, committedAudioSettings, ensureMixer, hasRuntimeOwner, mediaElementConnectionOwners, reportRouteFilterIssues, reportUnavailableFilters, runtimeSources, setActionError, setMeterLevels, setSourceStatus]);

  const onMediaPlaybackState = useCallback((sourceId: string, element: HTMLMediaElement | null) => {
    setMediaPlaybackStates((current) => {
      if (!element) {
        const next = { ...current };
        delete next[sourceId];
        return next;
      }
      return { ...current, [sourceId]: { paused: element.paused, ended: element.ended } };
    });
  }, [setMediaPlaybackStates]);

  const releaseNativeApplicationAudio = useCallback((runtimeId: string) => {
    const applicationAudioInput = applicationAudioInputs.current.get(runtimeId);
    if (!applicationAudioInput) return;
    applicationAudioInputs.current.delete(runtimeId);
    applicationAudioSessions.current.delete(runtimeId);
    applicationAudioInput.close();
    void api.stopApplicationAudioCapture(runtimeId).catch(() => undefined);
  }, [api, applicationAudioInputs, applicationAudioSessions]);

  const stopRuntimeRaw = useCallback((runtimeId: string, clearStatus = true, preserveNativeAudioInput = false) => {
    const stream = runtimes.current.get(runtimeId);
    // Remove ownership before stopping tracks so the resulting `ended` events
    // are not mistaken for an unexpected device disconnect.
    runtimes.current.delete(runtimeId);
    stream?.getTracks().forEach((track) => track.stop());
    if (!preserveNativeAudioInput) releaseNativeApplicationAudio(runtimeId);
    mixer.current?.remove(runtimeId);
    runtimeSources.current.delete(runtimeId);
    noiseSuppressionFailures.current.delete(runtimeId);
    setMeterLevels((current) => { const next = { ...current }; delete next[runtimeId]; return next; });
    if (clearStatus) clearSourceStatus(runtimeId);
    setRuntimeRevision((value) => value + 1);
  }, [clearSourceStatus, mixer, noiseSuppressionFailures, releaseNativeApplicationAudio, runtimeSources, runtimes, setMeterLevels, setRuntimeRevision]);

  /**
   * Watches a runtime's tracks and, when the capture ends underneath it,
   * releases it, reports the disconnect and (for display/window sources) asks
   * the desktop restore flow to reacquire it.
   */
  const watchRuntimeEnd = useCallback((runtimeSource: ReturnType<typeof toRuntimeSource>, stream: MediaStream, generation: number, stopRuntimeNow: (runtimeId: string, clearStatus: boolean) => void) => {
    const runtimeId = runtimeSource.id;
    const isDesktopCapture = runtimeSource.kind === 'display' || runtimeSource.kind === 'window';
    let removeVideoTrackListeners: () => void = () => {};
    const isCurrent = () => generation === captureSessionGeneration.current && runtimes.current.get(runtimeId) === stream;
    const clearEndedRuntime = () => {
      if (!isCurrent() || stream.getTracks().some((track) => track.readyState !== 'ended')) return false;
      removeVideoTrackListeners();
      runtimes.current.delete(runtimeId);
      mixer.current?.remove(runtimeId);
      releaseNativeApplicationAudio(runtimeId);
      setMeterLevels((current) => { const next = { ...current }; delete next[runtimeId]; return next; });
      setSourceStatus(runtimeId, { state: 'unavailable', message: 'Capture ended.' });
      setActionError(`${runtimeSource.name} disconnected.`);
      setRuntimeRevision((value) => value + 1);
      if (isDesktopCapture) desktopRestoreRef.current(runtimeSource);
      return true;
    };
    const handleEnded = () => { clearEndedRuntime(); };
    const removeEndedListeners = listenForMediaStreamEnd(stream, handleEnded);
    if (isDesktopCapture) {
      const videoTracks = stream.getVideoTracks();
      const handleVideoEnded = () => {
        if (!isCurrent() || videoTracks.some((track) => track.readyState === 'live')
          || stream.getTracks().every((track) => track.readyState === 'ended')) return;
        removeEndedListeners();
        removeVideoTrackListeners();
        stopRuntimeNow(runtimeId, false);
        setSourceStatus(runtimeId, { state: 'unavailable', message: 'Capture video ended.' });
        setActionError(`${runtimeSource.name} disconnected.`);
        desktopRestoreRef.current(runtimeSource);
      };
      for (const track of videoTracks) track.addEventListener('ended', handleVideoEnded);
      removeVideoTrackListeners = () => {
        for (const track of videoTracks) track.removeEventListener('ended', handleVideoEnded);
      };
    }
    return { handleEnded, removeEndedListeners };
  }, [captureSessionGeneration, desktopRestoreRef, mixer, releaseNativeApplicationAudio, runtimes, setActionError, setMeterLevels, setRuntimeRevision, setSourceStatus]);

  /**
   * Adds the stream's audio to the mixer and applies committed settings.
   * Returns false when the attach was superseded, cancelled or the capture ended
   * while the route was being built (the caller then stops without a status).
   */
  const routeStreamAudio = useCallback(async (
    runtimeId: string,
    stream: MediaStream,
    generation: number,
    end: { handleEnded: () => void; removeEndedListeners: () => void },
  ): Promise<boolean> => {
    const superseded = () => generation !== captureSessionGeneration.current || runtimes.current.get(runtimeId) !== stream;
    try {
      const audioMixer = ensureMixer();
      const settingsAtCreation = committedAudioSettings(runtimeId);
      const routeAlreadyExists = audioMixer.sourceIds().includes(runtimeId);
      const routeSettings = routeAlreadyExists ? settingsAtCreation : { ...settingsAtCreation, programActive: false };
      const noiseSuppressionReady = await audioMixer.add(runtimeId, stream, routeSettings);
      if (runtimes.current.get(runtimeId) !== stream) {
        end.removeEndedListeners();
        return false;
      }
      if (generation !== captureSessionGeneration.current) {
        stopRuntimeRaw(runtimeId);
        end.removeEndedListeners();
        return false;
      }
      if (hasStreamEnded(stream)) {
        end.handleEnded();
        end.removeEndedListeners();
        return false;
      }
      reportRouteFilterIssues(runtimeId, noiseSuppressionReady);
      await applyCommittedAudioSettings(runtimeId);
      reportUnavailableFilters(runtimeId, audioMixer);
      await audioMixer.resume();
      if (superseded()) {
        end.removeEndedListeners();
        return false;
      }
      if (hasStreamEnded(stream)) {
        end.handleEnded();
        audioMixer.remove(runtimeId);
        end.removeEndedListeners();
        return false;
      }
      setMeterLevels((current) => ({ ...current, [runtimeId]: SILENT_LEVEL }));
    } catch (error) {
      if (superseded()) {
        end.removeEndedListeners();
        return false;
      }
      setActionError(`Audio source could not be added: ${friendlyError(error)}`);
    }
    return true;
  }, [applyCommittedAudioSettings, captureSessionGeneration, committedAudioSettings, ensureMixer, reportRouteFilterIssues, reportUnavailableFilters, runtimes, setActionError, setMeterLevels, stopRuntimeRaw]);

  const attachRuntime = useCallback(async (source: StreamSource, incoming: MediaStream, preserveNativeAudioInput = false) => {
    const generation = captureSessionGeneration.current;
    const runtimeSource = toRuntimeSource(source);
    const runtimeId = runtimeSource.id;
    const existing = runtimes.current.get(runtimeId);
    const windowAudio = stripWindowStreamAudio(source, incoming, existing);
    const stream = windowAudio.stream;
    runtimeSources.current.set(runtimeId, runtimeSource);
    const existingWindowAudio = runtimeSource.kind === 'window' && (
      (existing?.getAudioTracks().some((track) => track.readyState === 'live') ?? false)
      || applicationAudioInputs.current.has(runtimeId)
      || (mixer.current?.sourceIds().includes(runtimeId) ?? false)
    );
    const suppressedWindowAudio = windowAudio.suppressed || existingWindowAudio;
    const cameraAudioUpgrade = isCameraAudioUpgrade(runtimeSource, existing, stream);
    if (shouldDiscardIncomingStream({ preserveNativeAudioInput, cameraAudioUpgrade, existingWindowAudio, existing, stream })) {
      stream.getTracks().forEach((track) => track.stop());
      const status = attachedRuntimeStatus(suppressedWindowAudio);
      setSourceStatus(runtimeId, status);
      if (status.state === 'warning') setActionError(status.message);
      return;
    }
    if (existing && existing !== stream) {
      stopRuntimeRaw(runtimeId, false, preserveNativeAudioInput);
      runtimeSources.current.set(runtimeId, runtimeSource);
    }
    setSourceStatus(runtimeId, { state: 'starting' });
    runtimes.current.set(runtimeId, stream);
    setRuntimeRevision((value) => value + 1);
    const end = watchRuntimeEnd(runtimeSource, stream, generation, stopRuntimeRaw);
    if (hasStreamEnded(stream)) {
      end.handleEnded();
      end.removeEndedListeners();
      return;
    }
    if (stream.getAudioTracks().length > 0 && !await routeStreamAudio(runtimeId, stream, generation, end)) return;
    if (hasStreamEnded(stream)) {
      if (runtimes.current.get(runtimeId) === stream) end.handleEnded();
      mixer.current?.remove(runtimeId);
      end.removeEndedListeners();
      return;
    }
    const status = attachedRuntimeStatus(suppressedWindowAudio);
    setSourceStatus(runtimeId, status);
    if (status.state === 'warning') setActionError(status.message);
  }, [applicationAudioInputs, captureSessionGeneration, mixer, routeStreamAudio, runtimeSources, runtimes, setActionError, setRuntimeRevision, setSourceStatus, stopRuntimeRaw, watchRuntimeEnd]);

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
  }, [applicationAudioInputs, attachRuntime, mixer, runtimes, setActionError, setSourceStatus, stopRuntimeRaw]);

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
  }, [allSourcesRef, programSourceIdsRef, retainedSourceIdsRef, runtimeSources, runtimes, stopRuntimeRaw]);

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
  }, [allSources, applyCommittedAudioSettings, mixer, programProject, programSourceIds, programSourceOriginIds, runtimeSources]);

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
  }, [allSources, mixer, params.retainedSourceIds, previouslyOwnedRuntimeIds, programProject, programSourceIds, releaseRuntimeOwnership, runtimeSources, runtimes, stopRuntimeRaw]);
}
