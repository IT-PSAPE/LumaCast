import { useCallback, useState } from 'react';
import { retainDesktopAudioTracks } from '../../desktop-audio-capture';
import { bindDesktopCaptureSource } from '../../desktop-capture-binding';
import { captureTargetForOption } from '../../../shared/capture-target';
import { captureAudioModeForSource, hasWindowCaptureAudioIntent, uniqueAudioApplicationForPath, WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE, type CaptureAudioMode } from '../../../shared/capture-audio';
import { type AudioApplicationOption, type CaptureCursorMode, type DesktopSourceOption, type StreamSource } from '../../../shared/desktop-api';
import { friendlyError } from '../../shared/friendly-error';
import { getOriginSourceId, toRuntimeSource } from '../../source-runtime';
import { createSource } from '../../shared/source-factory';
import { desktopAudioCaptureModeForPlatform, supportsApplicationAudioCapture } from '../../../shared/platform-capabilities';
import { CaptureOperationCancelled, isCaptureOperationCancelled } from './capture-support';
import type { CaptureCore } from './capture-core';
import type { NativeAudio } from './use-native-audio';
import type { RuntimeLifecycle } from './use-runtime-lifecycle';
import type { UseCaptureParams } from './use-capture';

/** Screen/window/audio capture picker state and the add / reconnect flow for a chosen desktop source. */
export function useDesktopCapturePicker(
  core: CaptureCore,
  params: UseCaptureParams,
  deps: Pick<RuntimeLifecycle, 'attachRuntime'> & Pick<NativeAudio, 'startNativeAudioRuntime'>,
) {
  const { manualCaptureRevision, captureAudioApplicationRequest, captureSessionGeneration, isVisibleInDraft, findSourceByOrigin, setSourceStatus, desktopRestoreAttempts } = core;
  const { api, project, setActionError, working, setWorking, closeSourceMenu, addToActiveScene, updateSource } = params;
  const { attachRuntime, startNativeAudioRuntime } = deps;
  const [captureOptions, setCaptureOptions] = useState<DesktopSourceOption[] | null>(null);
  const [captureKind, setCaptureKind] = useState<'screen' | 'window' | 'audio' | null>(null);
  const [captureTargetSourceId, setCaptureTargetSourceId] = useState<string | null>(null);
  const [captureAudioMode, setCaptureAudioMode] = useState<CaptureAudioMode>('off');
  const [captureAudioApplications, setCaptureAudioApplications] = useState<AudioApplicationOption[] | null>(null);
  const [captureAudioApplicationLoading, setCaptureAudioApplicationLoading] = useState(false);
  const [selectedCaptureAudioApplication, setSelectedCaptureAudioApplication] = useState<AudioApplicationOption | null>(null);
  const [captureCursorMode, setCaptureCursorMode] = useState<CaptureCursorMode>('motion');

  const loadCaptureAudioApplications = useCallback(async (savedApplicationPath?: string) => {
    const request = ++captureAudioApplicationRequest.current;
    setCaptureAudioApplicationLoading(true);
    try {
      const applications = await api.listAudioApplications();
      if (request !== captureAudioApplicationRequest.current) return;
      setCaptureAudioApplications(applications);
      if (savedApplicationPath) {
        setSelectedCaptureAudioApplication(uniqueAudioApplicationForPath(applications, savedApplicationPath, api.platform));
      } else {
        setSelectedCaptureAudioApplication((selected) => selected && applications.some((candidate) => candidate.pid === selected.pid && candidate.path === selected.path) ? selected : null);
      }
    } catch (error) {
      if (request === captureAudioApplicationRequest.current) {
        setCaptureAudioApplications(null);
        setSelectedCaptureAudioApplication(null);
        setActionError(`Could not list running applications: ${friendlyError(error)}`);
      }
    } finally {
      if (request === captureAudioApplicationRequest.current) setCaptureAudioApplicationLoading(false);
    }
  }, [api, setActionError]);

  const onLoadCaptureAudioApplications = useCallback(() => {
    if (captureKind === 'window') return;
    void loadCaptureAudioApplications();
  }, [captureKind, loadCaptureAudioApplications]);
  const onSelectCaptureAudioApplication = useCallback((application: AudioApplicationOption | null) => {
    setSelectedCaptureAudioApplication(application);
  }, []);

  const supportsSystemAudio = desktopAudioCaptureModeForPlatform(api.platform) !== 'unavailable';
  const supportsApplicationAudio = supportsApplicationAudioCapture(api.platform);

  const openCapturePicker = async (kind: 'screen' | 'window' | 'audio', targetSourceId?: string, audioModeOverride?: CaptureAudioMode) => {
    const manualRevision = ++manualCaptureRevision.current;
    closeSourceMenu();
    setActionError('');
    let savedApplicationPath: string | undefined;
    let initialAudioMode: CaptureAudioMode = 'off';
    if (targetSourceId) {
      const target = findSourceByOrigin(targetSourceId);
      if (target?.kind === 'display' || target?.kind === 'window') {
        setCaptureCursorMode(target.cursorMode ?? 'motion');
        initialAudioMode = kind === 'window' ? 'off' : audioModeOverride ?? captureAudioModeForSource(target, api.platform);
        savedApplicationPath = initialAudioMode === 'application' ? target.captureAudioApplicationPath : undefined;
      }
    }
    if (kind === 'window') initialAudioMode = 'off';
    if ((initialAudioMode === 'system' && !supportsSystemAudio)
      || (initialAudioMode === 'application' && !supportsApplicationAudio)) initialAudioMode = 'off';
    setCaptureAudioMode(kind === 'audio' ? 'off' : initialAudioMode);
    captureAudioApplicationRequest.current += 1;
    setCaptureAudioApplications(null);
    setSelectedCaptureAudioApplication(null);
    setCaptureAudioApplicationLoading(false);
    setWorking(true);
    try {
      const sources = await api.listDesktopSources(kind === 'audio' ? 'screen' : kind);
      if (manualRevision !== manualCaptureRevision.current) return;
      setCaptureKind(kind);
      setCaptureTargetSourceId(targetSourceId ?? null);
      setCaptureOptions(sources);
      if (initialAudioMode === 'application' && savedApplicationPath) void loadCaptureAudioApplications(savedApplicationPath);
    } catch (error) {
      if (manualRevision === manualCaptureRevision.current) setActionError(`Could not list capture sources: ${friendlyError(error)}`);
    } finally {
      if (manualRevision === manualCaptureRevision.current) setWorking(false);
    }
  };


  const addDesktopCapture = async (option: DesktopSourceOption) => {
    if (!project || working) return;
    const generation = captureSessionGeneration.current;
    const pickerKind = captureKind;
    if (!pickerKind) return;
    const reconnectSource = captureTargetSourceId ? findSourceByOrigin(captureTargetSourceId) : null;
    const isWindowCapture = pickerKind === 'window' || (pickerKind === 'screen' && option.kind === 'window');
    const unsupportedWindowAudioRequested = isWindowCapture
      && (captureAudioMode !== 'off'
        || (reconnectSource?.kind === 'window' && hasWindowCaptureAudioIntent(reconnectSource)));
    const selectedAudioMode = pickerKind === 'audio' || isWindowCapture ? 'off' : captureAudioMode;
    const selectedApplication = selectedAudioMode === 'application' ? selectedCaptureAudioApplication : null;
    if (selectedAudioMode === 'system' && !supportsSystemAudio) {
      setActionError('System audio capture is unavailable on this platform.');
      return;
    }
    if (selectedAudioMode === 'application' && (!supportsApplicationAudio || !selectedApplication)) {
      setActionError('Select an application before starting capture with application audio.');
      return;
    }
    const reconnectKindMatches = pickerKind === 'audio'
      ? reconnectSource?.kind === 'desktop-audio'
      : reconnectSource?.kind === 'display' || reconnectSource?.kind === 'window';
    if (reconnectSource && reconnectKindMatches && !isVisibleInDraft(reconnectSource)) {
      const originId = getOriginSourceId(reconnectSource);
      if (pickerKind === 'audio') {
        updateSource(originId, (current) => getOriginSourceId(current) === originId
          ? { ...current, captureId: option.id }
          : current);
      } else {
        const reboundSource = bindDesktopCaptureSource(reconnectSource, option, captureCursorMode);
        const configuredSource = {
          ...reboundSource,
          captureAudioEnabled: selectedAudioMode !== 'off',
          captureAudioMode: selectedAudioMode === 'off' ? undefined : selectedAudioMode,
          captureAudioApplicationPath: selectedAudioMode === 'application' ? selectedApplication?.path : undefined,
        };
        updateSource(originId, (current) => getOriginSourceId(current) === originId
          ? {
            ...current,
            captureId: option.id,
            captureBindingId: configuredSource.captureBindingId,
            captureTarget: configuredSource.captureTarget,
            cursorMode: configuredSource.cursorMode,
            captureAudioEnabled: configuredSource.captureAudioEnabled,
            captureAudioMode: configuredSource.captureAudioMode,
            captureAudioApplicationPath: configuredSource.captureAudioApplicationPath,
          }
          : current);
      }
      if (unsupportedWindowAudioRequested && reconnectSource?.kind === 'window') {
        const runtimeId = toRuntimeSource(reconnectSource).id;
        setSourceStatus(runtimeId, { state: 'warning', message: WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE });
        setActionError(WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE);
      }
      setCaptureOptions(null);
      setCaptureKind(null);
      setCaptureTargetSourceId(null);
      setCaptureAudioMode('off');
      setCaptureAudioApplications(null);
      setSelectedCaptureAudioApplication(null);
      return;
    }
    setWorking(true);
    setActionError('');
    let stream: MediaStream | null = null;
    let audioUnavailable = unsupportedWindowAudioRequested;
    let audioWarning = unsupportedWindowAudioRequested
      ? `${WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE} Video capture is still active.`
      : '';
    try {
      const displayLoopback = pickerKind === 'audio' || (selectedAudioMode === 'system' && api.platform === 'win32');
      const captureAudio = pickerKind === 'audio' || displayLoopback;
      // Start the media request in the picker click handler so Chromium keeps
      // the user's gesture while main validates and grants the chosen source.
      const mediaRequest = navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: pickerKind === 'audio' ? 1 : project.output.frameRate, max: pickerKind === 'audio' ? 1 : project.output.frameRate }, cursor: captureCursorMode } as MediaTrackConstraints,
        audio: captureAudio,
      });
      void mediaRequest.catch(() => undefined);
      await api.prepareDesktopCapture(option.id, captureAudio);
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      stream = await mediaRequest;
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      if (pickerKind !== 'audio' && !displayLoopback && stream.getAudioTracks().length > 0) {
        const unexpectedAudioTracks = stream.getAudioTracks();
        const videoTracks = stream.getVideoTracks();
        unexpectedAudioTracks.forEach((track) => track.stop());
        stream = new MediaStream(videoTracks);
      }
      let source: StreamSource;
      if (pickerKind === 'audio') {
        const audioTracks = retainDesktopAudioTracks(stream);
        if (audioTracks.length === 0) throw new Error('The system did not provide a desktop audio track.');
        stream = new MediaStream(audioTracks);
        const reconnectSource = captureTargetSourceId
          ? findSourceByOrigin(captureTargetSourceId, 'desktop-audio')
          : null;
        if (captureTargetSourceId && !reconnectSource) throw new Error('The desktop audio source is no longer available.');
        source = reconnectSource
          ? { ...reconnectSource, captureId: option.id }
          : createSource('desktop-audio', project.output, 'Desktop Audio', { captureId: option.id });
      } else if (captureTargetSourceId) {
        const reconnectSource = findSourceByOrigin(captureTargetSourceId);
        if (!reconnectSource) throw new Error('The capture source is no longer available.');
        source = {
          ...bindDesktopCaptureSource(reconnectSource, option, captureCursorMode),
          captureAudioEnabled: selectedAudioMode !== 'off',
          captureAudioMode: selectedAudioMode === 'off' ? undefined : selectedAudioMode,
          captureAudioApplicationPath: selectedAudioMode === 'application' ? selectedApplication?.path : undefined,
        };
      } else {
        const kind = option.kind === 'screen' ? 'display' : 'window';
        source = createSource(kind, project.output, option.name, {
          captureId: option.id,
          captureTarget: captureTargetForOption(option),
          cursorMode: captureCursorMode,
          captureAudioEnabled: selectedAudioMode !== 'off',
          captureAudioMode: selectedAudioMode === 'off' ? undefined : selectedAudioMode,
          captureAudioApplicationPath: selectedAudioMode === 'application' ? selectedApplication?.path : undefined,
        });
      }
      if (pickerKind !== 'audio') {
        const liveVideoTracks = stream.getVideoTracks().filter((track) => track.readyState === 'live');
        if (liveVideoTracks.length === 0) throw new Error('The selected capture did not provide a live video track.');
        audioUnavailable ||= selectedAudioMode === 'system' && displayLoopback && stream.getAudioTracks().length === 0;
        if (selectedAudioMode === 'application' || (selectedAudioMode === 'system' && api.platform === 'darwin')) {
          try {
            await startNativeAudioRuntime(source, selectedAudioMode, selectedApplication ?? undefined, stream);
            stream = null;
          } catch (error) {
            if (isCaptureOperationCancelled(error)) throw error;
            audioUnavailable = true;
            audioWarning = `Capture audio could not be started: ${friendlyError(error)}. Video capture is still active.`;
          }
        }
      }
      if (stream) {
        await attachRuntime(source, stream);
        stream = null;
      }
      if (generation !== captureSessionGeneration.current) throw new CaptureOperationCancelled();
      if (captureTargetSourceId) {
        updateSource(getOriginSourceId(source), (current) => ({ ...current, captureId: option.id, ...(source.kind === 'display' || source.kind === 'window' ? {
          captureBindingId: source.captureBindingId,
          captureTarget: source.captureTarget,
          cursorMode: source.cursorMode,
          captureAudioEnabled: source.captureAudioEnabled,
          captureAudioMode: source.captureAudioMode,
          captureAudioApplicationPath: source.captureAudioApplicationPath,
        } : {}) }));
        if (source.kind === 'display' || source.kind === 'window') {
          desktopRestoreAttempts.current.delete(toRuntimeSource(source).id);
        }
      } else {
        addToActiveScene(source);
      }
      if (audioUnavailable) {
        const runtimeId = toRuntimeSource(source).id;
        const message = audioWarning || 'System audio was not provided. Video capture is still active.';
        setSourceStatus(runtimeId, { state: 'warning', message });
        setActionError(message);
      }
      setCaptureOptions(null);
      setCaptureKind(null);
      setCaptureTargetSourceId(null);
      setCaptureAudioMode('off');
      setCaptureAudioApplications(null);
      setSelectedCaptureAudioApplication(null);
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (!isCaptureOperationCancelled(error)) setActionError(`Could not start capture: ${friendlyError(error)}`);
    } finally {
      setWorking(false);
    }
  };

  const resetPicker = () => {
    setCaptureOptions(null);
    setCaptureKind(null);
    setCaptureTargetSourceId(null);
    setCaptureAudioMode('off');
    setCaptureAudioApplications(null);
    setCaptureAudioApplicationLoading(false);
    setSelectedCaptureAudioApplication(null);
  };

  return {
    captureOptions, captureKind, captureTargetSourceId, setCaptureOptions, setCaptureKind, setCaptureTargetSourceId,
    supportsSystemAudio, supportsApplicationAudio, captureAudioMode, setCaptureAudioMode,
    captureAudioApplications, captureAudioApplicationLoading, selectedCaptureAudioApplication,
    onLoadCaptureAudioApplications, onSelectCaptureAudioApplication,
    captureCursorMode, setCaptureCursorMode, openCapturePicker, addDesktopCapture, resetPicker,
  };
}

export type DesktopCapturePicker = ReturnType<typeof useDesktopCapturePicker>;
