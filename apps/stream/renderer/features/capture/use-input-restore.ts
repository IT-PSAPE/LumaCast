import { useEffect } from 'react';
import { friendlyError } from '../../shared/friendly-error';
import { getInputCaptureStream, listInputDevices, type InputCaptureKind } from './helpers';
import type { CaptureCore } from './capture-core';
import type { RuntimeLifecycle } from './use-runtime-lifecycle';
import type { UseCaptureParams } from './use-capture';

/** Re-acquires camera and microphone streams for active sources (startup, device changes). */
export function useInputRestore(core: CaptureCore, params: UseCaptureParams, lifecycle: Pick<RuntimeLifecycle, 'attachRuntime' | 'stopRuntimeRaw'>) {
  const { runtimeRevision, inputRestoreAttempts, setInputDeviceOptions, inputDeviceRevision, runtimes, runtimeOwnershipEpochs, inputRestoreInFlight, restoreBlockedProject, captureSessionGeneration, setSourceStatus, clearSourceStatus, reportCameraAudioFailure } = core;
  const { projectRef, allSources, allSourcesRef, activeSourceIds, activeSourceIdsRef, setActionError } = params;
  const { attachRuntime, stopRuntimeRaw } = lifecycle;
  const inputRestoreSignature = JSON.stringify(allSources
    .filter((source) => activeSourceIds.has(source.id) && (source.kind === 'camera' || source.kind === 'microphone'))
    .map((source) => ({ id: source.id, kind: source.kind as InputCaptureKind, deviceId: source.deviceId ?? '', captureAudioEnabled: source.captureAudioEnabled === true, audioDeviceId: source.audioDeviceId ?? '', name: source.name, inputDeviceRevision })));

  useEffect(() => {
    if (restoreBlockedProject.current && projectRef.current === restoreBlockedProject.current) return;
    restoreBlockedProject.current = null;
    const sources = JSON.parse(inputRestoreSignature) as Array<{ id: string; kind: InputCaptureKind; deviceId: string; captureAudioEnabled: boolean; audioDeviceId: string; name: string; inputDeviceRevision: number }>;
    for (const candidate of sources) {
      const source = allSources.find((item) => item.id === candidate.id);
      if (!source || runtimes.current.has(source.id)) continue;
      const baseAttemptKey = `${source.id}:${source.deviceId ?? 'default'}`;
      const generation = captureSessionGeneration.current;
      const ownershipEpoch = runtimeOwnershipEpochs.current.get(source.id) ?? 0;
      const isCurrentOwner = () => (runtimeOwnershipEpochs.current.get(source.id) ?? 0) === ownershipEpoch;
      const inFlightKey = `${baseAttemptKey}:${generation}:${ownershipEpoch}`;
      const attemptKey = `${baseAttemptKey}:${inputDeviceRevision}`;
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
      }).finally(() => inputRestoreInFlight.current.delete(inFlightKey));
    }
  }, [activeSourceIdsRef, allSources, allSourcesRef, attachRuntime, clearSourceStatus, inputDeviceRevision, inputRestoreSignature, projectRef, reportCameraAudioFailure, setActionError, setSourceStatus, stopRuntimeRaw, runtimeOwnershipEpochs, runtimeRevision, restoreBlockedProject, runtimes, captureSessionGeneration, inputRestoreAttempts, inputRestoreInFlight, setInputDeviceOptions]);
}
