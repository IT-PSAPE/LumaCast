import { useCallback, useRef, useState } from 'react';
import { bindDesktopCaptureSource } from './desktop-capture-binding';
import { captureAudioModeForSource, captureTargetForOption, uniqueAudioApplicationForPath, WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE, type CaptureAudioMode, desktopAudioCaptureModeForPlatform, supportsApplicationAudioCapture } from '@lumacast/stream-model';
import type { AudioApplicationOption, CaptureCursorMode, DesktopSourceOption, StreamSource } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { getOriginSourceId, getSourceRuntimeId, toRuntimeSource } from '../../source/source-runtime';
import { CaptureOperationCancelled, isCaptureOperationCancelled } from './capture-support';
import { desktopFrameRateForSource } from './desktop-frame-rate';
import {
  acquireDesktopStream, audioOnlyStream, buildDesktopCaptureSource, desktopAudioSelectionError, desktopBindingPatch,
  desktopCaptureAudioFields, resolveDesktopAudioSelection, videoOnlyStream, type DesktopAudioSelection, type PickerKind,
} from './desktop-capture-steps';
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
  const { api, project, programProject, programSourceIds, retainedSourceIds, outgoingSourceIds, outgoingFrameRate, setActionError, working, setWorking, closeSourceMenu, addToActiveScene, updateSource } = params;
  const { attachRuntime, startNativeAudioRuntime } = deps;
  const [captureOptions, setCaptureOptions] = useState<DesktopSourceOption[] | null>(null);
  const [captureKind, setCaptureKind] = useState<'screen' | 'window' | 'audio' | null>(null);
  const [captureTargetSourceId, setCaptureTargetSourceId] = useState<string | null>(null);
  const [captureAudioMode, setCaptureAudioMode] = useState<CaptureAudioMode>('off');
  const [captureAudioApplications, setCaptureAudioApplications] = useState<AudioApplicationOption[] | null>(null);
  const [captureAudioApplicationLoading, setCaptureAudioApplicationLoading] = useState(false);
  const [selectedCaptureAudioApplication, setSelectedCaptureAudioApplication] = useState<AudioApplicationOption | null>(null);
  const [captureCursorMode, setCaptureCursorMode] = useState<CaptureCursorMode>('motion');
  const [restoreRevision, setRestoreRevision] = useState(0);
  const listedAt = useRef(0);
  const workingRevision = useRef<number | null>(null);
  const beginPickerWork = (revision: number) => {
    workingRevision.current = revision;
    setWorking(true);
  };
  const finishPickerWork = (revision: number) => {
    if (workingRevision.current !== revision) return;
    workingRevision.current = null;
    setWorking(false);
  };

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
  }, [api, captureAudioApplicationRequest, setActionError]);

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
    // An interrupted restore can be retried when the picker closes.
    for (const [id, attempt] of desktopRestoreAttempts.current) {
      if (attempt.inFlight) desktopRestoreAttempts.current.delete(id);
    }
    setCaptureOptions(null);
    setCaptureKind(kind);
    setCaptureTargetSourceId(targetSourceId ?? null);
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
    beginPickerWork(manualRevision);
    try {
      const sources = await api.listDesktopSources(kind === 'audio' ? 'screen' : kind);
      if (manualRevision !== manualCaptureRevision.current) return;
      listedAt.current = Date.now();
      setCaptureOptions(sources);
      if (initialAudioMode === 'application' && savedApplicationPath) void loadCaptureAudioApplications(savedApplicationPath);
    } catch (error) {
      if (manualRevision === manualCaptureRevision.current) {
        setCaptureKind(null);
        setCaptureTargetSourceId(null);
        setRestoreRevision((revision) => revision + 1);
        setActionError(`Could not list capture sources: ${friendlyError(error)}`);
      }
    } finally {
      finishPickerWork(manualRevision);
    }
  };

  const resetPicker = () => {
    manualCaptureRevision.current += 1;
    captureAudioApplicationRequest.current += 1;
    listedAt.current = 0;
    setCaptureOptions(null);
    setCaptureKind(null);
    setCaptureTargetSourceId(null);
    setCaptureAudioMode('off');
    setCaptureAudioApplications(null);
    setCaptureAudioApplicationLoading(false);
    setSelectedCaptureAudioApplication(null);
    setRestoreRevision((revision) => revision + 1);
    if (workingRevision.current !== null) finishPickerWork(workingRevision.current);
  };

  /** Re-points a hidden (not on-screen) source at the chosen capture without starting a runtime. */
  const rebindHiddenSource = (
    reconnectSource: StreamSource,
    option: DesktopSourceOption,
    pickerKind: PickerKind,
    selection: DesktopAudioSelection,
    selectedApplication: AudioApplicationOption | null,
  ) => {
    const originId = getOriginSourceId(reconnectSource);
    const patch = pickerKind === 'audio'
      ? { captureId: option.id }
      : desktopBindingPatch({
        ...bindDesktopCaptureSource(reconnectSource, option, captureCursorMode),
        ...desktopCaptureAudioFields(selection.selectedAudioMode, selectedApplication),
      }, option.id);
    updateSource(originId, (current) => getOriginSourceId(current) === originId ? { ...current, ...patch } : current);
    if (selection.unsupportedWindowAudioRequested && reconnectSource.kind === 'window') {
      setSourceStatus(toRuntimeSource(reconnectSource).id, { state: 'warning', message: WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE });
      setActionError(WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE);
    }
  };

  /** Starts native app/system audio for a freshly captured video stream; failure degrades to video-only with a warning. */
  const startCaptureAudio = async (
    source: StreamSource,
    stream: MediaStream,
    mode: CaptureAudioMode,
    application: AudioApplicationOption | null,
  ): Promise<{ stream: MediaStream | null; warning: string }> => {
    if (mode !== 'application' && !(mode === 'system' && api.platform === 'darwin')) return { stream, warning: '' };
    try {
      await startNativeAudioRuntime(source, mode, application ?? undefined, stream);
      return { stream: null, warning: '' };
    } catch (error) {
      if (isCaptureOperationCancelled(error)) throw error;
      return { stream, warning: `Capture audio could not be started: ${friendlyError(error)}. Video capture is still active.` };
    }
  };

  const addDesktopCapture = async (option: DesktopSourceOption) => {
    if (!project || working) return;
    const generation = captureSessionGeneration.current;
    const manualRevision = manualCaptureRevision.current;
    const isCancelled = () => generation !== captureSessionGeneration.current || manualRevision !== manualCaptureRevision.current;
    const pickerKind = captureKind;
    if (!pickerKind) return;
    const reconnectSource = captureTargetSourceId ? findSourceByOrigin(captureTargetSourceId) : null;
    const selection = resolveDesktopAudioSelection(pickerKind, option.kind, captureAudioMode, reconnectSource);
    const { selectedAudioMode, unsupportedWindowAudioRequested } = selection;
    const selectedApplication = selectedAudioMode === 'application' ? selectedCaptureAudioApplication : null;
    const audioError = desktopAudioSelectionError(selectedAudioMode, selectedApplication, { system: supportsSystemAudio, application: supportsApplicationAudio });
    if (audioError) {
      setActionError(audioError);
      return;
    }
    // Main expires listing grants after 30 seconds. Resolve the original target
    // again when the picker has been open long enough for that grant to expire.
    const refreshOption = async () => {
      if (Date.now() - listedAt.current < 25_000) return option;
      const refreshed = await api.resolveDesktopCapture(option.kind, option.id, captureTargetForOption(option));
      if (isCancelled()) throw new CaptureOperationCancelled();
      if (!refreshed || refreshed.kind !== option.kind) throw new Error('The selected capture source is no longer available.');
      return refreshed;
    };
    const reconnectKindMatches = pickerKind === 'audio'
      ? reconnectSource?.kind === 'desktop-audio'
      : reconnectSource?.kind === 'display' || reconnectSource?.kind === 'window';
    if (reconnectSource && reconnectKindMatches && !isVisibleInDraft(reconnectSource)) {
      beginPickerWork(manualRevision);
      try {
        const refreshed = await refreshOption();
        if (isCancelled()) throw new CaptureOperationCancelled();
        rebindHiddenSource(reconnectSource, refreshed, pickerKind, selection, selectedApplication);
        resetPicker();
      } catch (error) {
        if (!isCaptureOperationCancelled(error)) setActionError(`Could not select capture: ${friendlyError(error)}`);
      } finally {
        finishPickerWork(manualRevision);
      }
      return;
    }
    beginPickerWork(manualRevision);
    setActionError('');
    let stream: MediaStream | null = null;
    let audioWarning = unsupportedWindowAudioRequested
      ? `${WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE} Video capture is still active.`
      : '';
    let audioUnavailable = unsupportedWindowAudioRequested;
    let selectedOption = option;
    try {
      const displayLoopback = pickerKind === 'audio' || (selectedAudioMode === 'system' && api.platform === 'win32');
      const target = captureTargetSourceId ? findSourceByOrigin(captureTargetSourceId) : undefined;
      const frameRate = target ? desktopFrameRateForSource(getSourceRuntimeId(target), {
        programSourceIds, retainedSourceIds, outgoingSourceIds, outgoingFrameRate,
        programFrameRate: programProject?.output.frameRate, draftFrameRate: project.output.frameRate,
      }) : project.output.frameRate;
      stream = await acquireDesktopStream({
        option, pickerKind, captureAudio: displayLoopback, cursorMode: captureCursorMode,
        frameRate,
        prepare: async (_, includeSystemAudio) => {
          selectedOption = await refreshOption();
          if (isCancelled()) throw new CaptureOperationCancelled();
          await api.prepareDesktopCapture(selectedOption.id, includeSystemAudio);
        },
        isCancelled,
      });
      if (pickerKind === 'audio') stream = audioOnlyStream(stream);
      else if (!displayLoopback) stream = videoOnlyStream(stream);
      const source = buildDesktopCaptureSource({
        pickerKind, option: selectedOption, output: project.output, cursorMode: captureCursorMode,
        audioMode: selectedAudioMode, application: selectedApplication,
        isReconnect: captureTargetSourceId !== null,
        reconnectSource: captureTargetSourceId
          ? findSourceByOrigin(captureTargetSourceId, pickerKind === 'audio' ? 'desktop-audio' : undefined)
          : null,
      });
      if (pickerKind !== 'audio') {
        if (!stream.getVideoTracks().some((track) => track.readyState === 'live')) throw new Error('The selected capture did not provide a live video track.');
        audioUnavailable ||= selectedAudioMode === 'system' && displayLoopback && stream.getAudioTracks().length === 0;
        const audio = await startCaptureAudio(source, stream, selectedAudioMode, selectedApplication);
        stream = audio.stream;
        if (audio.warning) {
          audioUnavailable = true;
          audioWarning = audio.warning;
        }
      }
      if (stream) {
        await attachRuntime(source, stream);
        stream = null;
      }
      if (isCancelled()) throw new CaptureOperationCancelled();
      if (captureTargetSourceId) {
        updateSource(getOriginSourceId(source), (current) => ({ ...current, ...desktopBindingPatch(source, selectedOption.id) }));
        if (source.kind === 'display' || source.kind === 'window') desktopRestoreAttempts.current.delete(toRuntimeSource(source).id);
      } else {
        addToActiveScene(source);
      }
      if (audioUnavailable) {
        const message = audioWarning || 'System audio was not provided. Video capture is still active.';
        setSourceStatus(toRuntimeSource(source).id, { state: 'warning', message });
        setActionError(message);
      }
      resetPicker();
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      if (!isCaptureOperationCancelled(error)) setActionError(`Could not start capture: ${friendlyError(error)}`);
    } finally {
      finishPickerWork(manualRevision);
    }
  };

  return {
    captureOptions, captureKind, captureTargetSourceId, restoreRevision, setCaptureOptions, setCaptureKind, setCaptureTargetSourceId,
    supportsSystemAudio, supportsApplicationAudio, captureAudioMode, setCaptureAudioMode,
    captureAudioApplications, captureAudioApplicationLoading, selectedCaptureAudioApplication,
    onLoadCaptureAudioApplications, onSelectCaptureAudioApplication,
    captureCursorMode, setCaptureCursorMode, openCapturePicker, addDesktopCapture, resetPicker,
  };
}

export type DesktopCapturePicker = ReturnType<typeof useDesktopCapturePicker>;
