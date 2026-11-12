import { useState } from 'react';
import { WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE } from '../../../shared/capture-audio';
import type { AudioApplicationOption, StreamSource } from '../../../shared/desktop-api';
import { friendlyError } from '../../shared/friendly-error';
import { getOriginSourceId, toRuntimeSource } from '../../source/source-runtime';
import { createSource } from '../../shared/source-factory';
import { CaptureOperationCancelled, isCaptureOperationCancelled } from './capture-support';
import type { CaptureCore } from './capture-core';
import type { DesktopCapturePicker } from './use-desktop-capture-picker';
import type { NativeAudio } from './use-native-audio';
import type { RuntimeLifecycle } from './use-runtime-lifecycle';
import type { UseCaptureParams } from './use-capture';

/** Application-audio and system-audio source flows, plus toggling audio on a desktop capture. */
export function useAudioCaptureFlows(
  core: CaptureCore,
  params: UseCaptureParams,
  deps: Pick<RuntimeLifecycle, 'attachRuntime' | 'stripUnsupportedWindowAudio'>
    & Pick<NativeAudio, 'startSystemAudioRuntime' | 'startApplicationAudioRuntime'>
    & Pick<DesktopCapturePicker, 'openCapturePicker' | 'supportsApplicationAudio'>,
) {
  const { runtimes, captureSessionGeneration, isVisibleInDraft, findSourceByOrigin, setSourceStatus } = core;
  const { api, project, setActionError, working, setWorking, closeSourceMenu, addToActiveScene, updateSource } = params;
  const { attachRuntime, stripUnsupportedWindowAudio, startSystemAudioRuntime, startApplicationAudioRuntime, openCapturePicker, supportsApplicationAudio } = deps;
  const [applicationAudioOptions, setApplicationAudioOptions] = useState<AudioApplicationOption[] | null>(null);
  const [applicationAudioTargetSourceId, setApplicationAudioTargetSourceId] = useState<string | null>(null);

  const openApplicationAudioPicker = async (targetSourceId?: string) => {
    if (working) return;
    closeSourceMenu();
    setActionError('');
    setWorking(true);
    try {
      setApplicationAudioOptions(await api.listAudioApplications());
      setApplicationAudioTargetSourceId(targetSourceId ?? null);
    } catch (error) {
      setActionError(`Could not list running applications: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const addSystemAudioCapture = async (targetSourceId?: string) => {
    if (!project || working) return;
    const generation = captureSessionGeneration.current;
    closeSourceMenu();
    const target = targetSourceId
      ? findSourceByOrigin(targetSourceId, 'desktop-audio')
      : null;
    if (targetSourceId && !target) {
      setActionError('The desktop audio source is no longer available.');
      return;
    }
    if (target && !isVisibleInDraft(target)) return;
    const source = target ?? createSource('desktop-audio', project.output, 'Desktop Audio', { captureId: 'system' });
    setWorking(true);
    setActionError('');
    try {
      await startSystemAudioRuntime(source);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      if (!target) addToActiveScene(source);
    } catch (error) {
      if (!isCaptureOperationCancelled(error)) setActionError(`Could not capture desktop audio: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const chooseAudioApplication = async (application: AudioApplicationOption) => {
    if (!project || working) return;
    const generation = captureSessionGeneration.current;
    const target = applicationAudioTargetSourceId
      ? findSourceByOrigin(applicationAudioTargetSourceId, 'application-audio')
      : null;
    if (applicationAudioTargetSourceId && !target) {
      setActionError('The application-audio source is no longer available.');
      setApplicationAudioOptions(null);
      setApplicationAudioTargetSourceId(null);
      return;
    }
    if (target && !isVisibleInDraft(target)) {
      updateSource(getOriginSourceId(target), (current) => ({
        ...current,
        name: application.name,
        applicationPath: application.path,
      }));
      setApplicationAudioOptions(null);
      setApplicationAudioTargetSourceId(null);
      return;
    }
    const source = target
      ? { ...target, name: application.name, applicationPath: application.path }
      : createSource('application-audio', project.output, application.name, { applicationPath: application.path });
    setWorking(true);
    setActionError('');
    try {
      await startApplicationAudioRuntime(source, application);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      if (target) updateSource(getOriginSourceId(source), (current) => ({ ...current, name: application.name, applicationPath: application.path }));
      else addToActiveScene(source);
      setApplicationAudioOptions(null);
      setApplicationAudioTargetSourceId(null);
    } catch (error) {
      if (!isCaptureOperationCancelled(error)) setActionError(`Could not capture ${application.name}: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const toggleDesktopCaptureAudio = async (source: StreamSource, enabled: boolean) => {
    if ((source.kind !== 'display' && source.kind !== 'window') || working) return;
    if (enabled) {
      if (source.kind === 'window') {
        if (await stripUnsupportedWindowAudio(source)) return;
        const runtimeId = toRuntimeSource(source).id;
        const hasLiveVideo = runtimes.current.get(runtimeId)?.getVideoTracks()
          .some((track) => track.readyState === 'live') ?? false;
        const message = hasLiveVideo
          ? `${WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE} Video capture is still active.`
          : WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE;
        setSourceStatus(runtimeId, { state: 'warning', message });
        setActionError(message);
        return;
      }
      await openCapturePicker(
        'screen',
        getOriginSourceId(source),
        supportsApplicationAudio ? 'application' : 'off',
      );
      return;
    }
    if (!isVisibleInDraft(source)) {
      updateSource(getOriginSourceId(source), (current) => ({
        ...current,
        captureAudioEnabled: false,
        captureAudioMode: undefined,
        captureAudioApplicationPath: undefined,
      }));
      return;
    }
    const generation = captureSessionGeneration.current;
    const runtimeId = toRuntimeSource(source).id;
    const currentStream = runtimes.current.get(runtimeId);
    const videoTracks = currentStream?.getVideoTracks().map((track) => track.clone()) ?? [];
    const nextSource = { ...source, captureAudioEnabled: false, captureAudioMode: undefined, captureAudioApplicationPath: undefined };
    if (videoTracks.length === 0) {
      updateSource(getOriginSourceId(source), (current) => ({ ...current, captureAudioEnabled: false, captureAudioMode: undefined, captureAudioApplicationPath: undefined }));
      return;
    }
    setWorking(true);
    const nextStream = new MediaStream(videoTracks);
    try {
      await attachRuntime(nextSource, nextStream);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      updateSource(getOriginSourceId(source), (current) => ({ ...current, captureAudioEnabled: false, captureAudioMode: undefined, captureAudioApplicationPath: undefined }));
    } catch (error) {
      nextStream.getTracks().forEach((track) => track.stop());
      if (!isCaptureOperationCancelled(error)) setActionError(`System audio could not be disabled: ${friendlyError(error)}`);
    } finally { setWorking(false); }
  };

  const resetAudioFlows = () => {
    setApplicationAudioOptions(null);
    setApplicationAudioTargetSourceId(null);
  };

  return {
    applicationAudioOptions, applicationAudioTargetSourceId, setApplicationAudioOptions, setApplicationAudioTargetSourceId,
    openApplicationAudioPicker, addSystemAudioCapture, chooseAudioApplication, toggleDesktopCaptureAudio, resetAudioFlows,
  };
}
