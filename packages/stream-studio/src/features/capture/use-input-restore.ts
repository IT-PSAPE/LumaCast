import { useCallback, useEffect, useRef } from 'react';
import type { StreamSource } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { audioInputCaptureConstraints, cameraAudioRestoreAttemptKey, getInputCaptureStream, inputRestoreAttemptKey, listInputDevices, type InputCaptureKind } from './helpers';
import type { CaptureCore } from './capture-core';
import type { RuntimeLifecycle } from './use-runtime-lifecycle';
import type { UseCaptureParams } from './use-capture';

/** Re-acquires camera and microphone streams for active sources (startup, device changes). */
export function useInputRestore(core: CaptureCore, params: UseCaptureParams, lifecycle: Pick<RuntimeLifecycle, 'attachRuntime' | 'stopRuntimeRaw'>) {
  const { runtimeRevision, setRuntimeRevision, inputRestoreAttempts, setInputDeviceOptions, inputDeviceRevision, runtimes, runtimeOwnershipEpochs, inputRestoreInFlight, restoreBlockedProject, captureSessionGeneration, setSourceStatus, clearSourceStatus, reportCameraAudioFailure } = core;
  const { projectRef, allSources, allSourcesRef, activeSourceIds, activeSourceIdsRef, setActionError } = params;
  const { attachRuntime, stopRuntimeRaw } = lifecycle;
  const deviceRevisionRef = useRef(inputDeviceRevision);
  deviceRevisionRef.current = inputDeviceRevision;
  const inputRestoreSignature = JSON.stringify(allSources
    .filter((source) => activeSourceIds.has(source.id) && (source.kind === 'camera' || source.kind === 'microphone'))
    .map((source) => ({ id: source.id, kind: source.kind as InputCaptureKind, deviceId: source.deviceId ?? '', captureAudioEnabled: source.captureAudioEnabled === true, audioDeviceId: source.audioDeviceId ?? '', name: source.name, inputDeviceRevision })));

  useEffect(() => {
    if (restoreBlockedProject.current && projectRef.current === restoreBlockedProject.current) return;
    restoreBlockedProject.current = null;
    const sources = JSON.parse(inputRestoreSignature) as Array<{ id: string; kind: InputCaptureKind; deviceId: string; captureAudioEnabled: boolean; audioDeviceId: string; name: string; inputDeviceRevision: number }>;
    for (const candidate of sources) {
      const source = allSources.find((item) => item.id === candidate.id);
      if (!source) continue;
      const baseAttemptKey = `${source.id}:${source.deviceId ?? 'default'}`;
      const generation = captureSessionGeneration.current;
      const ownershipEpoch = runtimeOwnershipEpochs.current.get(source.id) ?? 0;
      const isCurrentOwner = () => (runtimeOwnershipEpochs.current.get(source.id) ?? 0) === ownershipEpoch;
      const existing = runtimes.current.get(source.id);
      if (existing) {
        if (candidate.kind !== 'camera' || !candidate.captureAudioEnabled || !candidate.audioDeviceId
          || !existing.getVideoTracks().some((track) => track.readyState === 'live')
          || existing.getAudioTracks().some((track) => track.readyState === 'live')) continue;
        const attemptKey = cameraAudioRestoreAttemptKey(source, inputDeviceRevision);
        const inFlightKey = `${baseAttemptKey}:audio:${candidate.audioDeviceId}:${generation}:${ownershipEpoch}`;
        if (inputRestoreAttempts.current.has(attemptKey) || inputRestoreInFlight.current.has(inFlightKey)) continue;
        inputRestoreAttempts.current.add(attemptKey);
        inputRestoreInFlight.current.add(inFlightKey);
        const isCurrent = () => generation === captureSessionGeneration.current && isCurrentOwner()
          && runtimes.current.get(source.id) === existing && activeSourceIdsRef.current.has(source.id)
          && allSourcesRef.current.some((item) => item.id === source.id && item.captureAudioEnabled === true
            && item.audioDeviceId === candidate.audioDeviceId);
        void (async () => {
          let audio: MediaStream | undefined;
          let combined: MediaStream | undefined;
          try {
            audio = await navigator.mediaDevices.getUserMedia(audioInputCaptureConstraints(candidate.audioDeviceId));
            const audioTracks = audio.getAudioTracks().filter((track) => track.readyState === 'live');
            if (!audioTracks.length) throw new Error('The selected audio input did not provide an audio track.');
            if (!isCurrent()) return;
            const videoTracks = existing.getVideoTracks().filter((track) => track.readyState === 'live').map((track) => track.clone());
            if (!videoTracks.length) return;
            combined = new MediaStream([...videoTracks, ...audioTracks]);
            await attachRuntime(source, combined);
          } catch (error) {
            if (isCurrent()) reportCameraAudioFailure(source.id, error);
          } finally {
            // The attached stream owns its audio tracks. Discard everything else.
            const owned = combined && runtimes.current.get(source.id) === combined ? new Set(combined.getTracks()) : new Set<MediaStreamTrack>();
            for (const track of [...(audio?.getTracks() ?? []), ...(combined?.getTracks() ?? [])]) {
              if (!owned.has(track) && track.readyState !== 'ended') track.stop();
            }
            inputRestoreInFlight.current.delete(inFlightKey);
            if (deviceRevisionRef.current !== inputDeviceRevision) setRuntimeRevision((value) => value + 1);
          }
        })();
        continue;
      }
      const inFlightKey = `${baseAttemptKey}:${generation}:${ownershipEpoch}`;
      const attemptKey = inputRestoreAttemptKey(source, inputDeviceRevision);
      if (inputRestoreAttempts.current.has(attemptKey) || inputRestoreInFlight.current.has(inFlightKey)) continue;
      inputRestoreAttempts.current.add(attemptKey);
      inputRestoreInFlight.current.add(inFlightKey);
      setSourceStatus(source.id, { state: 'starting' });
      void getInputCaptureStream(candidate.kind, candidate.deviceId || undefined, source, candidate.captureAudioEnabled, candidate.audioDeviceId || undefined).then(async ({ stream, audioError }) => {
        if (generation !== captureSessionGeneration.current || !isCurrentOwner()) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (runtimes.current.has(source.id) || !activeSourceIdsRef.current.has(source.id)
          || !allSourcesRef.current.some((candidateSource) => candidateSource.id === source.id)) {
          stream.getTracks().forEach((track) => track.stop());
          clearSourceStatus(source.id);
          return;
        }
        await attachRuntime(source, stream);
        if (generation !== captureSessionGeneration.current || !isCurrentOwner()) {
          if (runtimes.current.get(source.id) === stream) stopRuntimeRaw(source.id);
          return;
        }
      if (audioError) reportCameraAudioFailure(source.id, audioError);
        const devices = await listInputDevices(candidate.kind).catch(() => null);
        if (generation !== captureSessionGeneration.current || !isCurrentOwner()) return;
        if (devices) setInputDeviceOptions((current) => ({ ...current, [candidate.kind]: devices }));
        if (candidate.kind === 'camera') {
          const audioDevices = await listInputDevices('microphone').catch(() => null);
          if (generation !== captureSessionGeneration.current || !isCurrentOwner()) return;
          if (audioDevices) setInputDeviceOptions((current) => ({ ...current, microphone: audioDevices }));
        }
      }).catch((error) => {
        if (generation !== captureSessionGeneration.current || !isCurrentOwner()) return;
        if (!activeSourceIdsRef.current.has(source.id)
          || !allSourcesRef.current.some((candidateSource) => candidateSource.id === source.id)) {
          clearSourceStatus(source.id);
          return;
        }
        setSourceStatus(source.id, { state: 'unavailable', message: friendlyError(error) });
        setActionError(`${candidate.name} is unavailable.`);
        void listInputDevices(candidate.kind).then((devices) => {
          setInputDeviceOptions((current) => ({ ...current, [candidate.kind]: devices }));
        }).catch(() => undefined);
      }).finally(() => {
        inputRestoreInFlight.current.delete(inFlightKey);
        if (deviceRevisionRef.current !== inputDeviceRevision) setRuntimeRevision((value) => value + 1);
      });
    }
  }, [activeSourceIdsRef, allSources, allSourcesRef, attachRuntime, clearSourceStatus, inputDeviceRevision, inputRestoreSignature, projectRef, reportCameraAudioFailure, setActionError, setRuntimeRevision, setSourceStatus, stopRuntimeRaw, runtimeOwnershipEpochs, runtimeRevision, restoreBlockedProject, runtimes, captureSessionGeneration, inputRestoreAttempts, inputRestoreInFlight, setInputDeviceOptions]);

  /** Asks for a device again. It is asked for once by itself, and another app may have let go of it since. */
  const retryInput = useCallback((source: Pick<StreamSource, 'id'>) => {
    for (const key of inputRestoreAttempts.current) {
      if (key.startsWith(`${source.id}:`)) inputRestoreAttempts.current.delete(key);
    }
    setRuntimeRevision((value) => value + 1);
  }, [inputRestoreAttempts, setRuntimeRevision]);

  return { retryInput };
}
