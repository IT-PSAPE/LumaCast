import { useCallback, useEffect, useLayoutEffect } from 'react';
import { WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE, type CaptureAudioMode } from '../../../shared/capture-audio';
import type { AudioApplicationOption, StreamSource } from '../../../shared/desktop-api';
import { friendlyError } from '../../shared/friendly-error';
import { toRuntimeSource } from '../../source/source-runtime';
import { CaptureOperationCancelled, hasLiveVideoTrack, isCaptureOperationCancelled } from './capture-support';
import { combineCaptureStreams } from './helpers';
import type { CaptureCore } from './capture-core';
import type { RuntimeLifecycle } from './use-runtime-lifecycle';
import type { UseCaptureParams } from './use-capture';

/** Native (application / system) audio capture runtimes and the frame consumer that feeds them. */
export function useNativeAudio(core: CaptureCore, params: UseCaptureParams, lifecycle: Pick<RuntimeLifecycle, 'attachRuntime' | 'stopRuntimeRaw'>) {
  const { mixer, ensureMixer, runtimes, runtimeSources, applicationAudioInputs, audioConsumer, applicationAudioSessions, nativeAudioStartupFailures, captureSessionGeneration, withNativeCaptureLock, setSourceStatus } = core;
  const { api, setActionError } = params;
  const { attachRuntime, stopRuntimeRaw } = lifecycle;
  const startNativeAudioRuntime = useCallback(async (
    source: StreamSource,
    mode: Exclude<CaptureAudioMode, 'off'>,
    application?: AudioApplicationOption,
    videoStream?: MediaStream,
  ) => {
    if (source.kind === 'window') throw new Error(WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE);
    const validSource = mode === 'application'
      ? source.kind === 'application-audio' || source.kind === 'display'
      : source.kind === 'desktop-audio' || source.kind === 'display';
    if (!validSource || (mode === 'application' && !application)) throw new Error('Invalid native audio capture request.');

    const generation = captureSessionGeneration.current;
    const runtimeSource = toRuntimeSource(source);
    const runtimeId = runtimeSource.id;
    await withNativeCaptureLock(runtimeId, async () => {
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      let existingInput = applicationAudioInputs.current.get(runtimeId);
      const existingRuntime = runtimes.current.get(runtimeId);
      const existingApplication = applicationAudioSessions.current.get(runtimeId);
      const sameAudioCapture = existingInput
        && (mode === 'system'
          ? !existingApplication
          : existingApplication?.pid === application!.pid && existingApplication.path === application!.path);
      if (existingInput && !sameAudioCapture) {
        applicationAudioInputs.current.delete(runtimeId);
        applicationAudioSessions.current.delete(runtimeId);
        existingInput.close();
        await api.stopApplicationAudioCapture(runtimeId).catch(() => undefined);
        existingInput = undefined;
      }
      if (existingInput && !videoStream && existingRuntime?.getTracks().some((track) => track.readyState === 'live')) {
        return;
      }

      runtimeSources.current.set(runtimeId, runtimeSource);
      setSourceStatus(runtimeId, { state: 'starting' });
      let input = existingInput;
      let combinedStream: MediaStream | null = null;
      if (!input) {
        input = await ensureMixer().createApplicationAudioInput();
        if (generation !== captureSessionGeneration.current) { input.close(); throw new CaptureOperationCancelled(); }
        applicationAudioInputs.current.set(runtimeId, input);
        if (mode === 'application') applicationAudioSessions.current.set(runtimeId, { pid: application!.pid, path: application!.path });
        else applicationAudioSessions.current.delete(runtimeId);
        const ownedInput = input;
        input.onError((error) => {
          if (generation !== captureSessionGeneration.current || applicationAudioInputs.current.get(runtimeId) !== ownedInput) return;
          void audioConsumer.current(runtimeId, { error: error.message }).catch(() => undefined);
        });
      }

      try {
        // Consumption deadlines begin only after the audio context can render.
        await ensureMixer().resume();
        if (!await input.ready()) throw new CaptureOperationCancelled();
        if (generation !== captureSessionGeneration.current || applicationAudioInputs.current.get(runtimeId) !== input) throw new CaptureOperationCancelled();
        if (!existingInput) {
          if (mode === 'application') await api.startApplicationAudioCapture(runtimeId, application!.pid, application!.path);
          else await api.startSystemAudioCapture(runtimeId);
        }
        if (generation !== captureSessionGeneration.current) {
          if (applicationAudioInputs.current.get(runtimeId) === input) {
            applicationAudioInputs.current.delete(runtimeId);
            applicationAudioSessions.current.delete(runtimeId);
            input.close();
            await api.stopApplicationAudioCapture(runtimeId).catch(() => undefined);
          }
          throw new CaptureOperationCancelled();
        }
        const startupFailure = nativeAudioStartupFailures.current.get(input);
        if (startupFailure) throw new Error(startupFailure);
        if (applicationAudioInputs.current.get(runtimeId) !== input) throw new CaptureOperationCancelled();

        if (videoStream) {
          // Runtime replacement stops every track in the old stream. Clone both
          // inputs so replacing a preview variant cannot stop the new capture
          // or the native helper's output tracks.
          const liveVideoTracks = videoStream.getVideoTracks().filter((track) => track.readyState === 'live');
          if (liveVideoTracks.length === 0) throw new Error('The selected window did not provide a live video track.');
          const videoOnly = new MediaStream(liveVideoTracks.map((track) => track.clone()));
          const audioOnly = new MediaStream(input.stream.getAudioTracks().map((track) => track.clone()));
          combinedStream = combineCaptureStreams(videoOnly, audioOnly);
        } else {
          combinedStream = input.stream;
        }
        await attachRuntime(runtimeSource, combinedStream, true);
        if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
        const attachFailure = nativeAudioStartupFailures.current.get(input);
        if (attachFailure) throw new Error(attachFailure);
        if (applicationAudioInputs.current.get(runtimeId) !== input) throw new CaptureOperationCancelled();
        if (videoStream && !hasLiveVideoTrack(runtimes.current.get(runtimeId) ?? combinedStream)) {
          throw new Error('The selected window did not provide a live video track.');
        }
        videoStream?.getTracks().forEach((track) => track.stop());
      } catch (error) {
        if (combinedStream && combinedStream !== input.stream) {
          if (runtimes.current.get(runtimeId) === combinedStream) stopRuntimeRaw(runtimeId, false, true);
          else combinedStream.getTracks().forEach((track) => track.stop());
        }
        const stillOwnsInput = applicationAudioInputs.current.get(runtimeId) === input;
        if (stillOwnsInput) {
          applicationAudioInputs.current.delete(runtimeId);
          applicationAudioSessions.current.delete(runtimeId);
          input.close();
        }
        if (stillOwnsInput && !nativeAudioStartupFailures.current.has(input)) {
          await api.stopApplicationAudioCapture(runtimeId).catch(() => undefined);
        }
        if (stillOwnsInput && generation === captureSessionGeneration.current && !isCaptureOperationCancelled(error)) {
          setSourceStatus(runtimeId, { state: 'unavailable', message: friendlyError(error) });
        }
        throw error;
      }
    });
  }, [api, applicationAudioInputs, applicationAudioSessions, attachRuntime, audioConsumer, captureSessionGeneration, ensureMixer, nativeAudioStartupFailures, runtimeSources, runtimes, setSourceStatus, stopRuntimeRaw, withNativeCaptureLock]);

  const startApplicationAudioRuntime = useCallback(async (source: StreamSource, application: AudioApplicationOption) => {
    if (source.kind !== 'application-audio') throw new Error('Invalid application-audio source.');
    await startNativeAudioRuntime(source, 'application', application);
  }, [startNativeAudioRuntime]);

  const startSystemAudioRuntime = useCallback(async (source: StreamSource) => {
    if (source.kind !== 'desktop-audio') throw new Error('Invalid desktop-audio source.');
    await startNativeAudioRuntime(source, 'system');
  }, [startNativeAudioRuntime]);

  const consumeApplicationAudioFrame = useCallback(async (sourceId: string, frame: ArrayBuffer | { error: string }): Promise<boolean> => {
    const input = applicationAudioInputs.current.get(sourceId);
    if (!input) return false;
    if (frame instanceof ArrayBuffer) {
      return input.push(frame);
    }
    const source = runtimeSources.current.get(sourceId);
    const runtime = runtimes.current.get(sourceId);
    const liveVideoTracks = runtime?.getVideoTracks().filter((track) => track.readyState === 'live') ?? [];
    nativeAudioStartupFailures.current.set(input, frame.error);
    if ((source?.kind === 'display' || source?.kind === 'window') && liveVideoTracks.length > 0) {
      const generation = captureSessionGeneration.current;
      runtimes.current.delete(sourceId);
      mixer.current?.remove(sourceId);
      runtime?.getAudioTracks().forEach((track) => track.stop());
      applicationAudioInputs.current.delete(sourceId);
      applicationAudioSessions.current.delete(sourceId);
      input.close();
      void api.stopApplicationAudioCapture(sourceId).catch(() => undefined);
      const videoOnlyStream = new MediaStream(liveVideoTracks);
      if (generation !== captureSessionGeneration.current) {
        videoOnlyStream.getTracks().forEach((track) => track.stop());
        return false;
      }
      void attachRuntime(source, videoOnlyStream).then(() => {
        if (generation !== captureSessionGeneration.current || runtimes.current.get(sourceId) !== videoOnlyStream) return;
        const message = `Capture audio stopped: ${frame.error}. Video capture is still active.`;
        setSourceStatus(sourceId, { state: 'warning', message });
        setActionError(message);
      }).catch(() => {
        videoOnlyStream.getTracks().forEach((track) => track.stop());
      });
      return false;
    }
    stopRuntimeRaw(sourceId, false);
    setSourceStatus(sourceId, { state: 'unavailable', message: frame.error });

    return false;
  }, [api, applicationAudioInputs, applicationAudioSessions, attachRuntime, captureSessionGeneration, mixer, nativeAudioStartupFailures, runtimeSources, runtimes, setActionError, setSourceStatus, stopRuntimeRaw]);
  useLayoutEffect(() => { audioConsumer.current = consumeApplicationAudioFrame; }, [audioConsumer, consumeApplicationAudioFrame]);
  useEffect(() => api.onApplicationAudioFrame((sourceId, frame) => audioConsumer.current(sourceId, frame)), [api, audioConsumer]);

  return { startNativeAudioRuntime, startApplicationAudioRuntime, startSystemAudioRuntime };
}

export type NativeAudio = ReturnType<typeof useNativeAudio>;
