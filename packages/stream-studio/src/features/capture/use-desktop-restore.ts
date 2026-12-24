import { useCallback, useEffect } from 'react';
import { bindDesktopCaptureSource } from './desktop-capture-binding';
import { captureAudioModeForSource, hasWindowCaptureAudioIntent, uniqueAudioApplicationForPath, WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE, flattenSourceNodes, supportsApplicationAudioCapture } from '@lumacast/stream-model';
import type { AudioApplicationOption } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { getOriginSourceId, getSourceRuntimeId, preserveDesktopCaptureRuntime, type RuntimeSource } from '../../source/source-runtime';
import { CaptureOperationCancelled, hasLiveVideoTrack, isCaptureOperationCancelled, type DesktopRestoreReason } from './capture-support';
import { desktopFrameRateForSource } from './desktop-frame-rate';
import { requestDesktopRestoreStream } from './desktop-restore-stream';
import { useDesktopFrameRate } from './use-desktop-frame-rate';
import type { CaptureCore } from './capture-core';
import type { NativeAudio } from './use-native-audio';
import type { RuntimeLifecycle } from './use-runtime-lifecycle';
import type { UseCaptureParams } from './use-capture';

/** Automatic restore of display/window captures after startup or an ended track, with bounded retries. */
export function useDesktopRestore(
  core: CaptureCore,
  params: UseCaptureParams,
  deps: Pick<RuntimeLifecycle, 'attachRuntime' | 'stopRuntimeRaw' | 'stripUnsupportedWindowAudio'>
    & Pick<NativeAudio, 'startNativeAudioRuntime'> & { captureKind: 'screen' | 'window' | 'audio' | null; restoreRevision: number },
) {
  const { manualCaptureRevision, desktopRestoreQueue, runtimeRevision, runtimes, runtimeOwnershipEpochs, restoreBlockedProject, captureSessionGeneration, setSourceStatus, clearSourceStatus, desktopRestoreAttempts, desktopRestoreRef } = core;
  const { api, projectRef, allSources, allSourcesRef, activeSourceIds, activeSourceIdsRef, programSourceIds, retainedSourceIds, outgoingSourceIds, outgoingFrameRate, displayFrameRate, programProject, setActionError, updateSource } = params;
  const { attachRuntime, stopRuntimeRaw, stripUnsupportedWindowAudio, startNativeAudioRuntime, captureKind, restoreRevision } = deps;
  useDesktopFrameRate(core, params);
  const restoreDesktopCapture = useCallback(async (source: RuntimeSource, reason: DesktopRestoreReason = 'startup') => {
    if ((source.kind !== 'display' && source.kind !== 'window') || captureKind !== null) return;
    const unsupportedWindowAudioRequested = hasWindowCaptureAudioIntent(source);
    const signature = JSON.stringify([
      source.kind,
      source.captureTarget ?? null,
      source.name,
      captureAudioModeForSource(source, api.platform),
      source.captureAudioApplicationPath ?? null,
      unsupportedWindowAudioRequested,
    ]);
    const ownershipEpoch = runtimeOwnershipEpochs.current.get(source.id) ?? 0;
    const previous = desktopRestoreAttempts.current.get(source.id);
    const sameOwnership = previous?.ownershipEpoch === ownershipEpoch;
    const attempts = previous?.signature === signature && sameOwnership ? previous.attempts : 0;
    const maximumAttempts = reason === 'track-ended' ? 2 : 1;
    if ((previous?.signature === signature && sameOwnership && previous.inFlight) || attempts >= maximumAttempts) return;

    const attempt = { signature, attempts: attempts + 1, inFlight: true, ownershipEpoch };
    desktopRestoreAttempts.current.set(source.id, attempt);
    const captureGeneration = captureSessionGeneration.current;
    const manualRevision = manualCaptureRevision.current;
    const isCurrent = () => captureGeneration === captureSessionGeneration.current
      && manualRevision === manualCaptureRevision.current
      && captureKind === null
      && (runtimeOwnershipEpochs.current.get(source.id) ?? 0) === ownershipEpoch
      && allSourcesRef.current.some((candidate) => candidate.id === source.id)
      && activeSourceIdsRef.current.has(source.id);
    if (!isCurrent()) {
      const record = desktopRestoreAttempts.current.get(source.id);
      if (record?.signature === signature && record.ownershipEpoch === ownershipEpoch) {
        desktopRestoreAttempts.current.set(source.id, { ...record, attempts, inFlight: false });
      }
      return;
    }

    let releaseLock!: () => void;
    const currentLock = new Promise<void>((resolve) => { releaseLock = resolve; });
    const previousLock = desktopRestoreQueue.current;
    const queuedLock = previousLock.catch(() => undefined).then(() => currentLock);
    desktopRestoreQueue.current = queuedLock;
    await previousLock.catch(() => undefined);

    let stream: MediaStream | null = null;
    let runtimeId: string | null = null;
    let cancelled = false;
    try {
      if (!isCurrent()) throw new CaptureOperationCancelled();

      setSourceStatus(source.id, { state: 'starting' });
      const kind = source.kind === 'display' ? 'screen' : 'window';
      const option = await api.resolveDesktopCapture(
        kind,
        source.captureId,
        source.captureTarget,
        source.captureTarget ? undefined : source.name,
      );
      if (!isCurrent()) throw new CaptureOperationCancelled();
      if (!option) throw new Error('The saved capture target could not be matched safely. Reconnect Capture to choose it.');

      const audioMode = captureAudioModeForSource(source, api.platform);
      const includeDisplayAudio = audioMode === 'system' && api.platform === 'win32';
      const frameRate = desktopFrameRateForSource(source.id, {
        programSourceIds, retainedSourceIds, outgoingSourceIds, outgoingFrameRate, displayFrameRate, programFrameRate: programProject?.output.frameRate,
        draftFrameRate: projectRef.current?.output.frameRate,
      });
      const cursorMode = source.cursorMode ?? 'motion';
      const requestStream = (withAudio: boolean) => requestDesktopRestoreStream({
        sourceId: option.id, frameRate, cursorMode, includeAudio: withAudio, isCurrent,
        prepare: () => api.prepareDesktopCapture(option.id, withAudio, 'automatic-restore'),
        getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
      });
      let audioUnavailable = unsupportedWindowAudioRequested;
      let audioWarning = unsupportedWindowAudioRequested
        ? `${WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE} Video capture is still active.`
        : '';
      try {
        stream = await requestStream(includeDisplayAudio);
      } catch (error) {
        if (!includeDisplayAudio) throw error;
        if (!isCurrent()) throw new CaptureOperationCancelled();
        stream = await requestStream(false);
        audioUnavailable = true;
        audioWarning = 'System audio was not restored. Window video capture is still active.';
      }
      if (!isCurrent()) throw new CaptureOperationCancelled();
      if (source.kind === 'window' && stream.getAudioTracks().length > 0) {
        const unexpectedAudioTracks = stream.getAudioTracks();
        const videoTracks = stream.getVideoTracks();
        unexpectedAudioTracks.forEach((track) => track.stop());
        stream = new MediaStream(videoTracks);
      }
      const liveVideoTracks = stream.getVideoTracks().filter((track) => track.readyState === 'live');
      if (liveVideoTracks.length === 0) throw new Error('The selected window did not provide a live video track.');
      audioUnavailable ||= includeDisplayAudio && stream.getAudioTracks().length === 0;
      if (audioUnavailable && !audioWarning) audioWarning = 'System audio was not restored. Window video capture is still active.';

      const reboundSource = bindDesktopCaptureSource(source, option, cursorMode, 'automatic-restore');
      runtimeId = preserveDesktopCaptureRuntime(source, reboundSource);
      if ((audioMode === 'application' && supportsApplicationAudioCapture(api.platform))
        || (audioMode === 'system' && api.platform === 'darwin')) {
        try {
          let application: AudioApplicationOption | undefined;
          if (audioMode === 'application') {
            const applications = await api.listAudioApplications();
            if (!isCurrent()) throw new CaptureOperationCancelled();
            application = uniqueAudioApplicationForPath(applications, source.captureAudioApplicationPath, api.platform) ?? undefined;
            if (!application) {
              audioUnavailable = true;
              audioWarning = 'The saved application is unavailable or matches multiple running instances. Video capture is still active.';
            }
          }
          if (audioMode === 'system' || application) {
            await startNativeAudioRuntime(reboundSource, audioMode, application, stream);
            if (!isCurrent()) throw new CaptureOperationCancelled();
            if (!runtimes.current.get(runtimeId)?.getVideoTracks().some((track) => track.readyState === 'live')) {
              throw new Error('The selected window did not provide a live video track.');
            }
            stream = null;
          }
        } catch (error) {
          if (isCaptureOperationCancelled(error) || !isCurrent()) throw new CaptureOperationCancelled();
          audioUnavailable = true;
          audioWarning = `${audioMode === 'application' ? 'Application' : 'System'} audio could not be restored: ${friendlyError(error)}. Video capture is still active.`;
        }
      } else if (audioMode !== 'off' && !includeDisplayAudio) {
        audioUnavailable = true;
        audioWarning = `${audioMode === 'application' ? 'Application' : 'System'} audio is not supported on this platform. Video capture is still active.`;
      }
      if (stream) {
        if (!hasLiveVideoTrack(stream)) throw new Error('The selected window did not provide a live video track.');
        if (!isCurrent()) throw new CaptureOperationCancelled();
        await attachRuntime(reboundSource, stream);
        if (!isCurrent()) throw new CaptureOperationCancelled();
        stream = null;
      }
      if (!isCurrent()) throw new CaptureOperationCancelled();
      // A fresh OS handle belongs to every draft occurrence still using this input.
      const draftSources = projectRef.current?.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)) ?? [];
      for (const candidate of draftSources) {
        if (candidate.kind !== source.kind || getSourceRuntimeId(candidate) !== source.id) continue;
        updateSource(getOriginSourceId(candidate), (current) => current.kind === source.kind
          && getSourceRuntimeId(current) === source.id
          ? {
            ...current,
            captureId: option.id,
            captureTarget: reboundSource.captureTarget,
            cursorMode: reboundSource.cursorMode,
          }
          : current);
      }
      if (audioUnavailable) {
        setSourceStatus(runtimeId, { state: 'warning', message: audioWarning });
        setActionError(audioWarning);
      }
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      cancelled = isCaptureOperationCancelled(error) || !isCurrent();
      if (!isCaptureOperationCancelled(error) && isCurrent()) {
        const message = error instanceof Error ? error.message : friendlyError(error);
        setSourceStatus(source.id, { state: 'unavailable', message });
        setActionError(`${source.name} could not be restored. Use Reconnect Capture to choose it.`);
      } else if ((!desktopRestoreAttempts.current.has(source.id) || desktopRestoreAttempts.current.get(source.id) === attempt)
        && captureGeneration === captureSessionGeneration.current
        && (runtimeOwnershipEpochs.current.get(source.id) ?? 0) === ownershipEpoch
        && (!runtimes.current.has(source.id) || runtimes.current.get(source.id) === stream)) {
        clearSourceStatus(source.id);
      }
    } finally {
      const record = desktopRestoreAttempts.current.get(source.id);
      if (record === attempt) {
        if (cancelled && attempts === 0) desktopRestoreAttempts.current.delete(source.id);
        else desktopRestoreAttempts.current.set(source.id, { ...record, attempts: cancelled ? attempts : record.attempts, inFlight: false });
      }
      releaseLock();
      if (desktopRestoreQueue.current === queuedLock) desktopRestoreQueue.current = Promise.resolve();
      // A manual capture can replace this runtime while an attach is pending.
      // Only stop the stream still owned by this restore.
      if (runtimeId && stream && runtimes.current.get(runtimeId) === stream) stopRuntimeRaw(runtimeId, false);
    }
  }, [activeSourceIdsRef, allSourcesRef, api, attachRuntime, captureKind, captureSessionGeneration, clearSourceStatus, desktopRestoreAttempts, desktopRestoreQueue, manualCaptureRevision, programSourceIds, retainedSourceIds, outgoingSourceIds, outgoingFrameRate, displayFrameRate, programProject?.output.frameRate, projectRef, runtimeOwnershipEpochs, runtimes, setActionError, setSourceStatus, startNativeAudioRuntime, stopRuntimeRaw, updateSource]);

  desktopRestoreRef.current = (source) => { void restoreDesktopCapture(source, 'track-ended'); };

  useEffect(() => {
    for (const source of allSources) {
      if (source.kind === 'window') void stripUnsupportedWindowAudio(source);
    }
  }, [allSources, runtimeRevision, stripUnsupportedWindowAudio]);

  const desktopRestoreSignature = JSON.stringify(allSources
    .filter((source) => activeSourceIds.has(source.id) && (source.kind === 'display' || source.kind === 'window'))
    .map((source) => ({
      id: source.id,
      kind: source.kind,
      captureId: source.captureId ?? '',
      captureTarget: source.captureTarget ?? null,
      name: source.name,
      captureAudioMode: captureAudioModeForSource(source, api.platform),
      captureAudioApplicationPath: source.captureAudioApplicationPath ?? '',
    })));

  useEffect(() => {
    if (captureKind !== null || (restoreBlockedProject.current && projectRef.current === restoreBlockedProject.current)) return;
    for (const source of allSources) {
      if ((source.kind !== 'display' && source.kind !== 'window') || !activeSourceIdsRef.current.has(source.id)) continue;
      const stream = runtimes.current.get(source.id);
      if (stream?.getVideoTracks().some((track) => track.readyState === 'live')) continue;
      void restoreDesktopCapture(source, 'startup');
    }
  }, [activeSourceIdsRef, allSources, captureKind, desktopRestoreSignature, projectRef, restoreBlockedProject, restoreDesktopCapture, restoreRevision, runtimeRevision, runtimes]);
}
