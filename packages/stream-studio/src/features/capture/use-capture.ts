import { useCallback, useEffect, useMemo, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { MeterLevels } from '../../audio/meter-levels';
import { AudioMixerEngine } from '../../audio/audio-mixer';
import type { AudioOutputDeviceOption } from '../../audio/audio-output-devices';
import type { CaptureAudioMode, AudioApplicationOption, CaptureCursorMode, DesktopSourceOption, StreamAPI, StreamAudioSettings, StreamProject, StreamScene, StreamSource } from '@lumacast/stream-model';
import type { SceneRuntimeLease, SceneRuntimePair, SceneRuntimePort } from '../../shared/scene-runtime-port';
import { getSourceRuntimeId, type RuntimeSource } from '../../source/source-runtime';
import { useBrowserSessions } from './use-browser-sessions';
import { browserFrameRateForSource } from './browser-frame-rate';
import { useBrowserCapture } from './use-browser-capture';
import { useInputCapture } from './use-input-capture';
import type { SourceStatus } from './capture-support';
import type { InputCaptureKind, InputDeviceOption } from './helpers';
import { useCaptureCore } from './capture-core';
import { useRuntimeLifecycle, useRuntimeOwnershipSync } from './use-runtime-lifecycle';
import { useNativeAudio } from './use-native-audio';
import { useDesktopCapturePicker } from './use-desktop-capture-picker';
import { useAudioCaptureFlows } from './use-audio-capture-flows';
import { useInputRestore } from './use-input-restore';
import { useDesktopRestore } from './use-desktop-restore';

export type ApplicationAudioInput = Awaited<ReturnType<AudioMixerEngine['createApplicationAudioInput']>>;

export type { SourceStatus };

export interface UseCaptureParams {
  api: StreamAPI;
  project: StreamProject | null;
  projectRef: RefObject<StreamProject | null>;
  allSources: RuntimeSource[];
  allSourcesRef: RefObject<RuntimeSource[]>;
  /** Committed Program configuration; draft edits never change live audio routes. */
  programProject: StreamProject | null;
  /** Runtime IDs of sources currently visible in Program. */
  programSourceIds: ReadonlySet<string>;
  /** Logical source IDs visible in Program, disambiguating shared runtime resources. */
  programSourceOriginIds?: ReadonlySet<string>;
  /** Runtime resources still owned by an outgoing transition snapshot. */
  retainedSourceIds?: ReadonlySet<string>;
  /** Runtime IDs visible in the draft, including previews and thumbnails. */
  draftSourceIds?: ReadonlySet<string>;
  /** Runtime IDs and output rate retained by an outgoing transition. */
  outgoingSourceIds?: ReadonlySet<string>;
  outgoingFrameRate?: number;
  /** Set while a local display shows Program. */
  displayFrameRate?: number;
  liveScene: StreamScene | null;
  /** The memoized set of source ids currently rendered (depends on studio mode / multiview) — same value used to gate the RuntimeVideoBank. */
  activeSourceIds: Set<string>;
  /** Mirrors `activeSourceIds` every render, with a temporary override while Multiview is opening/closing — read by async callbacks that must see the current scope after an `await`. */
  activeSourceIdsRef: RefObject<Set<string>>;
  setActionError: (message: string) => void;
  working: boolean;
  setWorking: Dispatch<SetStateAction<boolean>>;
  displayCaptureSystemAudio: boolean;
  /** DOM map of mounted browser-source `<img>` elements, owned by App.tsx (rendered via RuntimeVideoBank). */
  imageElements: RefObject<Map<string, HTMLImageElement>>;
  /** Closes the Sources dock's "Add Source" menu — owned by the sources feature. */
  /** Adds a freshly created source to the active scene — owned by the sources feature. */
  addToActiveScene: (source: StreamSource) => StreamSource;
  /** Generic source patch — owned by the sources feature. */
  updateSource: (sourceId: string, update: (source: StreamSource) => StreamSource) => void;
}

export interface UseCaptureResult {
  runtimes: RefObject<Map<string, MediaStream>>;
  mixer: RefObject<AudioMixerEngine | null>;
  applicationAudioInputs: RefObject<Map<string, ApplicationAudioInput>>;
  applicationAudioSessions: RefObject<Map<string, { pid: number; path: string }>>;
  ensureMixer: () => AudioMixerEngine;
  attachRuntime: (source: StreamSource, stream: MediaStream, preserveNativeAudioInput?: boolean) => Promise<void>;
  stopRuntime: (sourceId: string) => void;
  /** Releases only the specific copy owned by the host-feed hook. */
  stopHostFeedRuntime: (sourceId: string, copy: MediaStream) => void;
  connectMediaElement: (source: StreamSource, element: HTMLMediaElement) => Promise<void>;
  onMediaPlaybackState: (sourceId: string, element: HTMLMediaElement | null) => void;
  onBrowserElement: (sourceId: string, image: HTMLImageElement) => () => void;
  mediaPlaybackStates: Record<string, { paused: boolean; ended: boolean }>;
  meterLevels: MeterLevels;
  sourceStatuses: Record<string, SourceStatus>;
  runtimeRevision: number;
  runtimesSnapshot: Map<string, MediaStream>;
  startApplicationAudioRuntime: (source: StreamSource, application: AudioApplicationOption) => Promise<void>;
  startSystemAudioRuntime: (source: StreamSource) => Promise<void>;
  /** Creates a scene duplication capability scoped to visible draft source ids. */
  createSceneRuntimePort: (visibleRuntimeSourceIds: ReadonlySet<string>) => SceneRuntimePort;
  clearNoiseSuppressionPreference: (sourceId: string) => void;
  /** Tears down every live runtime and capture dialog — called when the active scene collection changes. */
  resetForWorkspaceChange: () => void;

  audioSettings: StreamAudioSettings;
  audioOutputDevices: AudioOutputDeviceOption[];
  audioSettingsError: string;
  updateMonitoringDevice: (monitoringDeviceId: string) => Promise<void>;
  refreshAudioOutputDevices: () => Promise<void>;

  captureOptions: DesktopSourceOption[] | null;
  captureKind: 'screen' | 'window' | 'audio' | null;
  captureTargetSourceId: string | null;
  setCaptureOptions: Dispatch<SetStateAction<DesktopSourceOption[] | null>>;
  setCaptureKind: Dispatch<SetStateAction<'screen' | 'window' | 'audio' | null>>;
  setCaptureTargetSourceId: Dispatch<SetStateAction<string | null>>;
  resetPicker: () => void;
  supportsSystemAudio: boolean;
  supportsApplicationAudio: boolean;
  captureAudioMode: CaptureAudioMode;
  setCaptureAudioMode: Dispatch<SetStateAction<CaptureAudioMode>>;
  captureAudioApplications: AudioApplicationOption[] | null;
  captureAudioApplicationLoading: boolean;
  selectedCaptureAudioApplication: AudioApplicationOption | null;
  onLoadCaptureAudioApplications: () => void;
  onSelectCaptureAudioApplication: (application: AudioApplicationOption | null) => void;
  captureCursorMode: CaptureCursorMode;
  setCaptureCursorMode: Dispatch<SetStateAction<CaptureCursorMode>>;
  openCapturePicker: (kind: 'screen' | 'window' | 'audio', targetSourceId?: string, audioMode?: CaptureAudioMode) => Promise<void>;
  addDesktopCapture: (option: DesktopSourceOption) => Promise<void>;

  applicationAudioOptions: AudioApplicationOption[] | null;
  applicationAudioTargetSourceId: string | null;
  setApplicationAudioOptions: Dispatch<SetStateAction<AudioApplicationOption[] | null>>;
  setApplicationAudioTargetSourceId: Dispatch<SetStateAction<string | null>>;
  openApplicationAudioPicker: (targetSourceId?: string) => Promise<void>;
  addSystemAudioCapture: (targetSourceId?: string) => Promise<void>;
  chooseAudioApplication: (application: AudioApplicationOption) => Promise<void>;

  inputDevicePicker: InputCaptureKind | null;
  inputDeviceOptions: Record<InputCaptureKind, InputDeviceOption[]>;
  cameraAudioEnabled: boolean;
  setCameraAudioEnabled: Dispatch<SetStateAction<boolean>>;
  cameraAudioDeviceId: string;
  setCameraAudioDeviceId: Dispatch<SetStateAction<string>>;
  setInputDevicePicker: Dispatch<SetStateAction<InputCaptureKind | null>>;
  openInputDevicePicker: (kind: InputCaptureKind) => Promise<void>;
  chooseInputDevice: (device: InputDeviceOption) => Promise<void>;
  switchInputDevice: (source: StreamSource, deviceId: string | undefined) => Promise<void>;
  /** Asks for the device again after it was unavailable. */
  retryInput: (source: Pick<StreamSource, 'id'>) => void;
  updateCameraAudioSettings: (source: StreamSource, settings: Pick<StreamSource, 'captureAudioEnabled' | 'audioDeviceId'>) => Promise<void>;
  toggleDesktopCaptureAudio: (source: StreamSource, enabled: boolean) => Promise<void>;
  updateCameraCaptureSettings: (source: StreamSource, settings: Pick<StreamSource, 'cameraResolution' | 'cameraFrameRate'>) => Promise<void>;
}
/**
 * Everything to do with acquiring and keeping live media runtimes attached to
 * sources: desktop/window/display capture, camera/microphone, application
 * and system audio, browser-source frames/audio, the shared `AudioMixerEngine`,
 * audio output device selection, and audio level meters. Mirrors the exact
 * effects/timings of the former inline App.tsx implementation.
 */
/** Copies the mutable runtime map; `revision` is only the memoization key that says when a copy is due. */
function snapshotRuntimes(runtimes: Map<string, MediaStream>, revision: number): Map<string, MediaStream> {
  void revision;
  return new Map(runtimes);
}

export function useCapture(params: UseCaptureParams): UseCaptureResult {
  const { api, project, allSources, allSourcesRef, programSourceIds, activeSourceIds, activeSourceIdsRef, setActionError, working, setWorking, imageElements, addToActiveScene, updateSource } = params;

  const core = useCaptureCore(params);
  const { runtimes, runtimeSources, mixer, applicationAudioInputs, applicationAudioSessions, ensureMixer, releaseMixer, runtimeRevision, mediaPlaybackStates, meterLevels, sourceStatuses,
    captureSessionGeneration, manualCaptureRevision, captureAudioApplicationRequest, desktopRestoreAttempts, runtimeOwnershipEpochs, restoreBlockedProject, inputRestoreAttempts, inputRestoreInFlight,
    mediaElementConnectionOwners, previouslyOwnedRuntimeIds, inputDeviceOptions, setInputDeviceOptions, isVisibleInDraft, reportCameraAudioFailure, setSourceStatus,
    setSourceStatuses, setMediaPlaybackStates, audioSettings, audioOutputDevices, audioSettingsError, updateMonitoringDevice, refreshAudioOutputDevices,
    clearNoiseSuppressionPreference } = core;

  const lifecycle = useRuntimeLifecycle(core, params);
  const { connectMediaElement, onMediaPlaybackState, stopRuntimeRaw, attachRuntime, stripUnsupportedWindowAudio, stopRuntime } = lifecycle;
  const stopHostFeedRuntime = useCallback((sourceId: string, copy: MediaStream) => {
    if (runtimes.current.get(sourceId) === copy) stopRuntimeRaw(sourceId);
  }, [runtimes, stopRuntimeRaw]);
  const nativeAudio = useNativeAudio(core, params, lifecycle);
  const { startNativeAudioRuntime, startApplicationAudioRuntime, startSystemAudioRuntime } = nativeAudio;
  const picker = useDesktopCapturePicker(core, params, { attachRuntime, startNativeAudioRuntime });
  const audioFlows = useAudioCaptureFlows(core, params, {
    attachRuntime, stripUnsupportedWindowAudio, startSystemAudioRuntime, startApplicationAudioRuntime,
    openCapturePicker: picker.openCapturePicker, supportsApplicationAudio: picker.supportsApplicationAudio,
  });

  const {
    inputDevicePicker, setInputDevicePicker, cameraAudioEnabled, setCameraAudioEnabled, cameraAudioDeviceId, setCameraAudioDeviceId,
    openInputDevicePicker, chooseInputDevice, switchInputDevice, updateCameraAudioSettings, updateCameraCaptureSettings, resetInputCapture,
  } = useInputCapture({
    project, working, setWorking, setActionError, addToActiveScene, updateSource, captureSessionGeneration,
    runtimes, attachRuntime, isVisibleInDraft, reportCameraAudioFailure, inputDeviceOptions, setInputDeviceOptions,
  });

  // --- effects -------------------------------------------------------------
  // `useBrowserCapture` is called below the unmount cleanup; hold its reset in a ref so effect order is unchanged.
  const resetBrowserCaptureRef = useRef<() => void>(() => undefined);
  useEffect(() => () => {
    captureSessionGeneration.current += 1;
    manualCaptureRevision.current += 1;
    captureAudioApplicationRequest.current += 1;
    desktopRestoreAttempts.current.clear();
    restoreBlockedProject.current = null;
    inputRestoreAttempts.current.clear();
    inputRestoreInFlight.current.clear();
    resetBrowserCaptureRef.current();
    mediaElementConnectionOwners.current.clear();
    for (const stream of runtimes.current.values()) stream.getTracks().forEach((track) => track.stop());
    runtimes.current.clear();
    runtimeSources.current.clear();
    for (const [sourceId, input] of applicationAudioInputs.current) {
      void api.stopApplicationAudioCapture(sourceId).catch(() => undefined);
      input.close();
    }
    applicationAudioInputs.current.clear();
    applicationAudioSessions.current.clear();
    releaseMixer();
  }, [api, applicationAudioInputs, applicationAudioSessions, captureAudioApplicationRequest, captureSessionGeneration, desktopRestoreAttempts, inputRestoreAttempts, inputRestoreInFlight, manualCaptureRevision, mediaElementConnectionOwners, releaseMixer, restoreBlockedProject, runtimeSources, runtimes]);

  const { draftSourceIds, outgoingSourceIds, outgoingFrameRate, programProject } = params;
  const draftFrameRate = project?.output.frameRate;
  const programFrameRate = programProject?.output.frameRate;
  const browserFrameRate = useCallback((sourceId: string) => browserFrameRateForSource(sourceId, {
    draftSourceIds, programSourceIds, outgoingSourceIds, draftFrameRate, programFrameRate, outgoingFrameRate,
  }), [draftSourceIds, programSourceIds, outgoingSourceIds, draftFrameRate, programFrameRate, outgoingFrameRate]);
  const browserSessions = useBrowserSessions({
    api,
    sources: allSources,
    activeSourceIds,
    playbackSourceIds: params.retainedSourceIds ?? programSourceIds,
    defaultViewport: {
      width: project?.output.baseWidth ?? 1920,
      height: project?.output.baseHeight ?? 1080,
    },
    frameRateForSource: browserFrameRate,
    onError: setActionError,
    onSourceStatus: setSourceStatus,
  });
  const { onBrowserElement, resetBrowserCapture } = useBrowserCapture({
    api, allSources, allSourcesRef, activeSourceIds, activeSourceIdsRef, imageElements, runtimes, runtimeRevision,
    browserSessionRevision: browserSessions.readyRevision, getReadyBrowserSession: browserSessions.getReadySession,
    getBrowserFrameToken: browserSessions.getFrameToken,
    captureSessionGeneration, attachRuntime, stopRuntimeRaw, setSourceStatus,
  });
  resetBrowserCaptureRef.current = resetBrowserCapture;

  useRuntimeOwnershipSync(core, params, { stopRuntimeRaw });
  const { retryInput } = useInputRestore(core, params, { attachRuntime, stopRuntimeRaw });
  useDesktopRestore(core, params, { attachRuntime, stopRuntimeRaw, stripUnsupportedWindowAudio, startNativeAudioRuntime, captureKind: picker.captureKind, restoreRevision: picker.restoreRevision });

  // `runtimes` is a mutable ref; `runtimeRevision` is the explicit invalidation signal for the snapshot.
  const runtimesSnapshot = useMemo(() => snapshotRuntimes(runtimes.current, runtimeRevision), [runtimes, runtimeRevision]);

  const duplicateSceneRuntimePairs = useCallback(async (
    pairs: readonly SceneRuntimePair[],
    visibleSourceIds: ReadonlySet<string>,
  ): Promise<SceneRuntimeLease> => {
    let committed = false;
    let rolledBack = false;
    const rollback = () => {
      if (committed || rolledBack) return;
      rolledBack = true;
      for (const { duplicate } of pairs) if (duplicate.kind !== 'host-feed') stopRuntime(duplicate.id);
    };
    try {
      for (const { source, duplicate } of pairs) {
        if (!visibleSourceIds.has(source.id)) continue;
        // The host-feed hook attaches and releases its own copy once the new source exists.
        if (source.kind === 'host-feed') continue;
        const viewport = project ? { width: project.output.baseWidth, height: project.output.baseHeight } : undefined;
        const runtimeId = getSourceRuntimeId(source, viewport);
        const runtime = runtimes.current.get(runtimeId);
        if (!runtime) continue;
        if (source.kind === 'application-audio') {
          const session = applicationAudioSessions.current.get(runtimeId);
          if (!session) throw new Error(`The application-audio capture for ${source.name} is no longer active.`);
          await startApplicationAudioRuntime(duplicate, { ...session, name: source.name });
        } else if (source.kind === 'desktop-audio' && applicationAudioInputs.current.has(runtimeId)) {
          await startSystemAudioRuntime(duplicate);
        } else {
          const runtimeDuplicate = duplicate.kind === 'browser' && project
            ? {
              ...duplicate,
              browserViewportWidth: project.output.baseWidth,
              browserViewportHeight: project.output.baseHeight,
            }
            : duplicate;
          await attachRuntime(runtimeDuplicate, runtime.clone());
        }
      }
      return {
        commit: () => { committed = true; },
        rollback,
      };
    } catch (error) {
      rollback();
      throw error;
    }
  }, [applicationAudioInputs, applicationAudioSessions, attachRuntime, project, runtimes, startApplicationAudioRuntime, startSystemAudioRuntime, stopRuntime]);

  const createSceneRuntimePort = useCallback((visibleSourceIds: ReadonlySet<string>): SceneRuntimePort => ({
    duplicateSceneRuntimes: (pairs) => duplicateSceneRuntimePairs(pairs, visibleSourceIds),
  }), [duplicateSceneRuntimePairs]);

  const resetForWorkspaceChange = () => {
    captureSessionGeneration.current += 1;
    manualCaptureRevision.current += 1;
    captureAudioApplicationRequest.current += 1;
    desktopRestoreAttempts.current.clear();
    runtimeOwnershipEpochs.current.clear();
    restoreBlockedProject.current = params.projectRef.current;
    inputRestoreAttempts.current.clear();
    inputRestoreInFlight.current.clear();
    mediaElementConnectionOwners.current.clear();
    const runtimeIds = new Set([
      ...runtimes.current.keys(),
      ...applicationAudioInputs.current.keys(),
      ...(mixer.current?.sourceIds() ?? []),
    ]);
    for (const runtimeId of runtimeIds) stopRuntimeRaw(runtimeId);
    browserSessions.reset();
    resetBrowserCapture();
    runtimeSources.current.clear();
    previouslyOwnedRuntimeIds.current.clear();
    meterLevels.update(() => ({}));
    setSourceStatuses({});
    setMediaPlaybackStates({});
    picker.resetPicker();
    audioFlows.resetAudioFlows();
    resetInputCapture();
  };

  return {
    runtimes, mixer, applicationAudioInputs, applicationAudioSessions, ensureMixer,
    attachRuntime, stopRuntime, stopHostFeedRuntime, connectMediaElement, onMediaPlaybackState, onBrowserElement,
    mediaPlaybackStates, meterLevels, sourceStatuses, runtimeRevision, runtimesSnapshot,
    startApplicationAudioRuntime, startSystemAudioRuntime, createSceneRuntimePort, clearNoiseSuppressionPreference, resetForWorkspaceChange,
    audioSettings, audioOutputDevices, audioSettingsError, updateMonitoringDevice, refreshAudioOutputDevices,
    ...picker,
    ...audioFlows,
    inputDevicePicker, inputDeviceOptions, cameraAudioEnabled, setCameraAudioEnabled, cameraAudioDeviceId, setCameraAudioDeviceId,
    setInputDevicePicker, openInputDevicePicker, chooseInputDevice, switchInputDevice, updateCameraAudioSettings, toggleDesktopCaptureAudio: audioFlows.toggleDesktopCaptureAudio,
    updateCameraCaptureSettings, retryInput,
  };
}
