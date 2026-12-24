import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  getVisibleSourceIdsForScenes, isVideoEncoderAvailableOnPlatform, supportsDisplayCaptureSystemAudio, systemVideoEncoderForPlatform,
  DEFAULT_STREAM_APP_NAME, VIDEO_ENCODER_OPTIONS, type StreamAPI,
} from '@lumacast/stream-model';
import { ActionNotifications, PresentationImportNotification } from '../action-notifications';
import { supportsAudioOutputSelection } from '../audio/monitor-device-routing';
import { CanvasComposition } from '../canvas/canvas-composition';
import { DISPLAY_FRAME_RATE } from '../canvas/canvas-frames';
import { RuntimeVideoBank } from '../canvas/runtime-video-bank';
import { OperatorAnnouncer } from '../chrome/operator-announcer';
import { RecoveryDialog } from '../dialogs/recovery-dialog';
import { useCapture, useHostFeeds, type HostFeed } from '../features/capture';
import { usePreviewAudition } from '../features/media';
import { useMultiview } from '../features/multiview';
import { usePlaylists } from '../features/playlists';
import { useRecording } from '../features/recording';
import { useReplayBuffer } from '../features/replay-buffer';
import { useProgram, useRuntimeScopes, useScenes } from '../features/scenes';
import { useFileDrop, useSources } from '../features/sources';
import { useStreaming } from '../features/streaming';
import { useWorkbenchLayout } from '../features/workbench';
import { useWorkspace } from '../features/workspace';
import { createSource } from '../shared/source-factory';
import { multiviewTileCapacityFor } from '../popout/multiview-window';
import { resolveSlideControlSource, slideControlSources } from '../source/slide-control-sources';
import { resetSlidePlaybackStore } from '../source/slideshow';
import type { SourceStatus } from '../source/source-availability';
import { getSourceRuntimeId } from '../source/source-runtime';
import { AppDialogs } from './app-dialogs';
import { LiveFiguresProvider } from './live-figures';
import { PreviewOutputCanvas } from './preview-output-canvas';
import { ProgramHostPortal, useProgramHost } from './program-host';
import { StreamStudioContext, type StreamStudioContextValue } from './stream-studio-context';
import { useAppCommands } from './use-app-commands';
import { useEditorRuntimes } from './use-editor-runtimes';
import { useNdi } from './use-ndi';
import { useOperatorLock } from './operator-lock';
import { useProviderOperations } from './use-provider-operations';
import { WorkbenchProvider, type WorkbenchContextValue, type WorkbenchDockFeatures } from './workbench-context';
import { RemoteStudioSourceContext, type RemoteStudioSourceValue } from '../remote/remote-studio-source';

const NO_HOST_FEEDS: readonly HostFeed[] = [];

export interface StreamStudioProviderProps {
  api: StreamAPI;
  /** The name of the app hosting the studio. Shown in About and used for the default NDI sender name and popout window titles. Default `LumaStream`. */
  appName?: string;
  /** Shown in the About dialog; the dialog falls back to the product name alone when absent. */
  appVersion?: string;
  /** Called instead of the provider's own Settings state when an app shows settings itself. */
  onOpenSettings?: () => void;
  /** Return true for an output whose failure is already shown on its own card, so no global notification is raised for it. Default: none suppressed. */
  suppressOutputErrorNotification?: (outputId: string) => boolean;
  /**
   * `always` (default) polls the runtime stats for as long as the provider is mounted. `on-demand` polls only while
   * something shows them: a mounted channel list or a recording in progress. For a host that has its own poller of
   * the same process counters.
   */
  runtimeStatsPolling?: 'always' | 'on-demand';
  /** The host app's own pictures, offered as sources under its name. */
  hostFeeds?: readonly HostFeed[];
  /** A local display shows Program. Program then runs at a display's rate, whatever rate streams and recordings use. */
  programOnDisplay?: boolean;
  /**
   * Who controls this studio when it is not the operator at this machine, for example `Alex controls Stream`. While
   * set, everything that would change what is live is refused with this text; viewing stays open.
   */
  lockedReason?: string | null;
  /** Shows `lockedReason` above the controls it disables. */
  lockNotice?: ReactNode;
  children: ReactNode;
}

/**
 * Everything a Stream surface needs to run, owned in one place: the project, scenes, sources, playlists, capture,
 * Program and Preview runtimes, recording, streaming, replay buffer, NDI, notifications and the dialogs. It provides
 * the workbench context to its children and the studio context (`useStreamStudio`) for loading state and shell data.
 *
 * The Program canvas is rendered here, once, into a stable host element (see `program-host.tsx`); monitors only
 * show it. Window-level behaviour is opt-in: `useStreamShortcuts` for keyboard shortcuts and
 * `useStreamApplicationMenu` for the native application menu. Operating-system hotkeys stay here. Render it inside
 * the app's `TooltipProvider` and `OverlayStackProvider`.
 */
export function StreamStudioProvider({ api, appName = DEFAULT_STREAM_APP_NAME, appVersion, onOpenSettings, suppressOutputErrorNotification, runtimeStatsPolling = 'always', hostFeeds = NO_HOST_FEEDS, programOnDisplay = false, lockedReason = null, lockNotice, children }: StreamStudioProviderProps) {
  const platform = api.platform;
  const displayCaptureSystemAudio = supportsDisplayCaptureSystemAudio(platform);
  const systemVideoEncoder = systemVideoEncoderForPlatform(platform);
  const videoEncoderOptions = VIDEO_ENCODER_OPTIONS.filter((option) => isVideoEncoderAvailableOnPlatform(platform, option.value));
  const monitorDeviceSelectionSupported = typeof AudioContext !== 'undefined' && supportsAudioOutputSelection(AudioContext.prototype);

  const [actionFeedback, setActionFeedback] = useState({ message: '', sequence: 0 });
  const setActionError = useCallback((message: string) => {
    setActionFeedback((current) => ({ message, sequence: current.sequence + 1 }));
  }, []);
  const [working, setWorking] = useState(false);
  const providerOperations = useProviderOperations();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const windowShortcutsEnabled = useRef(false);
  const [shortcutsDialogOpen, setShortcutsDialogOpen] = useState(false);
  const [aboutDialogOpen, setAboutDialogOpen] = useState(false);
  const [ndiOutputDialogOpen, setNdiOutputDialogOpen] = useState(false);
  const [slideTargetSessionId, setSlideTargetSessionId] = useState<string | null>(null);

  const settingsOpenerRef = useRef<HTMLButtonElement | null>(null);
  const programHost = useProgramHost();
  const programCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewOutputCanvasRef = useRef<HTMLCanvasElement>(null);
  const videoElements = useRef(new Map<string, HTMLVideoElement>());
  const mediaElements = useRef(new Map<string, HTMLMediaElement>());
  const imageElements = useRef(new Map<string, HTMLImageElement>());
  // Async capture restoration reads the latest owner scope before attaching.
  const activeSourceIdsRef = useRef<Set<string>>(new Set());

  const [multiviewWindowOpen, setMultiviewWindowOpen] = useState(false);
  const [resourceStatuses, setResourceStatuses] = useState<Record<string, SourceStatus>>({});
  // Counted, because one scene can have several thumbnails on screen (a playlist and the scene library).
  const [visibleThumbnails, setVisibleThumbnails] = useState<ReadonlyMap<string, number>>(new Map());
  const reportThumbnailVisibility = useCallback((sceneId: string, visible: boolean) => {
    setVisibleThumbnails((current) => {
      const count = Math.max(0, (current.get(sceneId) ?? 0) + (visible ? 1 : -1));
      const next = new Map(current);
      if (count > 0) next.set(sceneId, count); else next.delete(sceneId);
      return next;
    });
  }, []);
  const workbench = useWorkbenchLayout();

  const workspace = useWorkspace({
    api,
    setActionError,
    working,
    setWorking,
    getProgramProject: () => program.programProject,
    isOutputActive: () => recording.isActive() || streaming.isActive() || replayBuffer.isActive() || ndi.starting || ndi.sending || ndi.stopping,
    flushSettings: () => streaming.flushSettings(),
    drainRecordings: async () => {
      streaming.cancelPendingStarts();
      const results = await Promise.allSettled([recording.drainForShutdown(), replayBuffer.drainForShutdown()]);
      const failures = results.flatMap((result) => result.status === 'rejected'
        ? [result.reason instanceof Error ? result.reason.message : 'Recording could not be completed.'] : []);
      if (failures.length) throw new Error(failures.join('\n'));
    },
    onWorkspaceChanging: () => {
      capture.resetForWorkspaceChange();
      program.resetForWorkspaceChange();
      resetSlidePlaybackStore();
      setSlideTargetSessionId(null);
      setResourceStatuses({});
      sources.resetForWorkspaceChange();
      scenes.resetForWorkspaceChange();
      streaming.setStreamDialogOpen(false);
    },
  });
  const { project, committedProject, allSources, projectRef } = workspace;
  const sceneEditing = workspace.sceneEdit !== null;
  const lock = useOperatorLock({ reason: lockedReason, setProjectValue: workspace.setProjectValue, setActionError });
  const { setProjectValue } = lock;
  const runInternal = <T,>(run: () => T): T => workspace.runOutsideSceneEdit(() => lock.runInternal(run));
  const workspaceKey = `${workspace.activeCollectionId ?? ''}:${workspace.activeProfileId ?? ''}`;

  const playlists = usePlaylists({ project, setProjectValue });

  const program = useProgram({ project: committedProject, workspaceKey });
  const {
    activeScene, liveScene, runtimeDraftProject, runtimeProgramProject, runtimeOutgoingProject,
    draftOriginIds, programOriginIds, runtimeSources, mountedSources, referencedSourceIds,
    visibleDraftSourceIds, visibleEditorRuntimeSources, programSourceIds, previewMediaSourceIds,
    retainedSourceIds, slideshowPlaybackSources,
  } = useRuntimeScopes(project, program, sceneEditing);
  const runtimeSourcesRef = useRef(runtimeSources);
  runtimeSourcesRef.current = runtimeSources;
  useEffect(() => {
    const ownedIds = new Set(mountedSources.map((source) => source.id));
    setResourceStatuses((current) => Object.keys(current).some((id) => !ownedIds.has(id))
      ? Object.fromEntries(Object.entries(current).filter(([id]) => ownedIds.has(id))) : current);
  }, [mountedSources]);
  const runtimeProjectRef = useRef(runtimeDraftProject);
  runtimeProjectRef.current = runtimeDraftProject;
  const reportResourceStatus = useCallback((sourceId: string, status: SourceStatus) => {
    setResourceStatuses((current) => current[sourceId]?.state === status.state && current[sourceId]?.message === status.message
      ? current : { ...current, [sourceId]: status });
  }, []);

  // Keep draft visibility separate from the Program and outgoing snapshots.
  const draftSourceIds = useMemo(() => {
    const ids = new Set<string>();
    if (runtimeDraftProject) {
      const sceneIds = [runtimeDraftProject.activeSceneId];
      if (multiviewWindowOpen) sceneIds.push(...runtimeDraftProject.scenes.slice(0, multiviewTileCapacityFor(runtimeDraftProject.scenes.length)).map((scene) => scene.id));
      sceneIds.push(...visibleThumbnails.keys());
      for (const id of getVisibleSourceIdsForScenes(runtimeDraftProject.scenes, sceneIds)) ids.add(id);
    }
    return ids;
  }, [runtimeDraftProject, multiviewWindowOpen, visibleThumbnails]);
  const outgoingSourceIds = useMemo(() => runtimeOutgoingProject && program.outgoingScene
    ? getVisibleSourceIdsForScenes(runtimeOutgoingProject.scenes, [program.outgoingScene.id]) : new Set<string>(),
  [runtimeOutgoingProject, program.outgoingScene]);
  // Thumbnail capture, Program playback, and audio output have distinct scopes.
  const activeSourceIds = useMemo(() => new Set([...retainedSourceIds, ...draftSourceIds]), [retainedSourceIds, draftSourceIds]);
  activeSourceIdsRef.current = activeSourceIds;

  const displayFrameRate = programOnDisplay ? DISPLAY_FRAME_RATE : undefined;
  const capture = useCapture({
    api, project: runtimeDraftProject, projectRef: runtimeProjectRef,
    allSources: runtimeSources, allSourcesRef: runtimeSourcesRef,
    liveScene: runtimeProgramProject?.scenes.find((scene) => scene.id === liveScene?.id) ?? null,
    programProject: runtimeProgramProject, programSourceIds, programSourceOriginIds: programOriginIds,
    retainedSourceIds, draftSourceIds, outgoingSourceIds, outgoingFrameRate: runtimeOutgoingProject?.output.frameRate, displayFrameRate,
    activeSourceIds, activeSourceIdsRef,
    setActionError, working, setWorking, displayCaptureSystemAudio, imageElements,
    addToActiveScene: (source) => sources.addToActiveScene(source),
    // Capture keeps the project in step with the devices it holds, whoever controls the studio.
    updateSource: (sourceId, update) => runInternal(() => {
      const originId = runtimeSourcesRef.current.find((source) => source.id === sourceId)?.originSourceId ?? sourceId;
      sources.updateSource(originId, (current) => {
        const updated = { ...update(current) } as typeof current & { originSourceId?: string };
        delete updated.originSourceId;
        return { ...updated, id: originId };
      });
    }),
  });
  const ndiActiveIds = useMemo(() => new Set([...activeSourceIds, ...retainedSourceIds]), [activeSourceIds, retainedSourceIds]);
  const ndi = useNdi({ api: api.ndi, sources: runtimeSources, activeIds: ndiActiveIds, capture,
    programCanvas: programCanvasRef, project: program.programProject, onError: setActionError });
  useHostFeeds({ scopeKey: workspaceKey, feeds: hostFeeds, sources: runtimeSources, activeIds: ndiActiveIds, attachRuntime: capture.attachRuntime, stopHostFeedRuntime: capture.stopHostFeedRuntime, onStatus: reportResourceStatus });
  const previewAudition = usePreviewAudition({
    sources: visibleEditorRuntimeSources, previewSourceIds: previewMediaSourceIds,
    previewOriginSourceIds: draftOriginIds, scopeKey: workspaceKey, onError: setActionError,
  });
  const editor = useEditorRuntimes(visibleEditorRuntimeSources, capture, {
    videoElements, mediaElements, imageElements,
    previewMediaElements: previewAudition.elements, previewMediaPlaybackStates: previewAudition.playbackStates,
  });

  const sources = useSources({
    api, project, projectRef, workspaceKey, allSources, activeScene, liveScene, programProject: program.programProject, sceneEditing, setProjectValue, setActionError, working, setWorking,
    videoElements: editor.videoElements, imageElements: editor.imageElements, mediaElements: editor.mediaElements, programSourceIds,
    runtimes: editor.runtimes, mixer: capture.mixer, applicationAudioInputs: editor.applicationAudioInputs,
    applicationAudioSessions: editor.applicationAudioSessions, attachRuntime: capture.attachRuntime, stopRuntime: capture.stopRuntime,
    startApplicationAudioRuntime: capture.startApplicationAudioRuntime, startSystemAudioRuntime: capture.startSystemAudioRuntime,
    clearNoiseSuppressionPreference: capture.clearNoiseSuppressionPreference,
  });
  const { isDragActive, ...fileDropHandlers } = useFileDrop({
    target: activeScene ? { sceneId: activeScene.id, workspaceKey } : null,
    onDropFiles: sources.addDroppedFiles,
    disabled: working || (lock.reason !== null && project?.studioMode === false),
  });
  const availableSlideSources = useMemo(() => slideControlSources(project, program.programProject, program.programSceneId),
    [project, program.programProject, program.programSceneId]);
  const slideControlSource = resolveSlideControlSource(availableSlideSources, slideTargetSessionId);
  useEffect(() => {
    if (slideControlSource) setSlideTargetSessionId(getSourceRuntimeId(slideControlSource));
  }, [slideControlSource]);
  useEffect(() => () => resetSlidePlaybackStore(), []);

  const scenes = useScenes({
    project, sceneEditing, setProjectValue, setActionError, working, setWorking, selectSource: sources.selectSource,
    programSceneId: program.programSceneId, canTransition: program.canTransition, commitProgram: program.commitProgram, finishProgramTransition: program.finishOutgoingProgram,
    sceneRuntimePort: capture.createSceneRuntimePort(visibleDraftSourceIds),
  });

  const multiview = useMultiview({
    project, projectRef, programSceneId: program.programSceneId, programFrameRate: program.programProject?.output.frameRate ?? null,
    previewOutputCanvasRef, programCanvasRef, chooseScene: lock.reason === null ? scenes.chooseScene : lock.refuse, transitionToScene: lock.reason === null ? scenes.transitionToScene : lock.refuse, setActionError,
    multiviewWindowOpen, setMultiviewWindowOpen, appName,
  });

  // A channel card shows its own output's failure, so the host's suppression applies only while a list is mounted.
  const channelListMounts = useRef(0);
  const [channelListMounted, setChannelListMounted] = useState(false);
  const registerChannelList = useCallback(() => {
    channelListMounts.current += 1;
    setChannelListMounted(true);
    return () => {
      channelListMounts.current -= 1;
      setChannelListMounted(channelListMounts.current > 0);
    };
  }, []);
  const suppressWhenCardMounted = useCallback(
    (outputId: string) => channelListMounts.current > 0 && suppressOutputErrorNotification?.(outputId) === true,
    [suppressOutputErrorNotification],
  );
  const recording = useRecording({ api, isClosing: workspace.isClosing, appName, project: program.programProject, programCanvasRef, ensureMixer: capture.ensureMixer, setActionError, working, setWorking });
  const streaming = useStreaming({
    api, project: program.programProject, programCanvasRef, ensureMixer: capture.ensureMixer, setActionError,
    suppressOutputErrorNotification: suppressWhenCardMounted, isClosing: workspace.isClosing, hasProviderOperations: providerOperations.hasOperations,
  });
  const startSelectedDestinations = () => {
    if (providerOperations.hasOperations()) {
      setActionError('Finish connecting or creating destinations before starting.');
      return;
    }
    streaming.startSelectedDestinations();
  };
  const replayBuffer = useReplayBuffer({ api, isClosing: workspace.isClosing, project: program.programProject, programCanvasRef, ensureMixer: capture.ensureMixer, setActionError, working, setWorking });

  const ownFeatures: WorkbenchDockFeatures = {
    workspace: { ...workspace, setProjectValue }, sources, capture, scenes, program, multiview, recording, streaming, replayBuffer, ndi, playlists,
  };
  const features = lock.protect(ownFeatures, project?.studioMode !== false);
  const startOperatorDestinations = lock.reason === null ? startSelectedDestinations : lock.refuse;

  const openSettings = (opener?: HTMLButtonElement | null) => {
    if (opener) settingsOpenerRef.current = opener;
    if (onOpenSettings) onOpenSettings(); else setSettingsOpen(true);
    void capture.refreshAudioOutputDevices();
  };

  // Shared by the Mixer and Sources docks' "Properties"/gear actions: select
  // the source, and reveal the Sources dock (which hosts the properties
  // panel) if hidden.
  const openSourceProperties = (sourceId: string) => {
    sources.selectSource(sourceId);
    if (!workbench.visibleDockIds.includes('sources')) workbench.toggleDock('sources');
  };

  const { hotkeys, appMenus } = useAppCommands({
    api, appName, platform, workbench, multiviewWindowOpen, setActionError, openSettings: () => openSettings(), startSelectedDestinations: startOperatorDestinations,
    setAboutDialogOpen, setShortcutsDialogOpen, windowShortcutsEnabled, working, hostOwnsSettings: Boolean(onOpenSettings),
    features,
  });

  const loaded = project && activeScene && liveScene ? { project, activeScene, liveScene } : null;
  const ready = loaded !== null;
  const workbenchContext: WorkbenchContextValue | null = loaded ? {
    api, platform, working, workbench, features, lockedReason: lock.reason, lockNotice,
    runtime: {
      project: loaded.project,
      activeScene: loaded.activeScene,
      liveScene: loaded.liveScene,
      allSources,
      runtimeDraftProject: runtimeDraftProject!,
      visibleEditorSources: visibleEditorRuntimeSources,
      visibleDraftSourceIds,
      programSourceIds,
      editorRuntimes: editor.runtimes.current,
      editorMediaElements: editor.mediaElements.current,
      editorMeterLevels: editor.meterLevels,
      editorMediaPlaybackStates: editor.mediaPlaybackStates,
      previewVideoElements: previewAudition.renderElements,
      previewOriginSourceIds: draftOriginIds,
      editorPreviewMediaElements: editor.previewMediaElements.current,
      editorPreviewMediaPlaybackStates: editor.previewMediaPlaybackStates,
      resourceStatuses,
      videoElements: videoElements.current,
      imageElements: imageElements.current,
      providerOperationCount: providerOperations.count,
      onThumbnailVisibilityChange: reportThumbnailVisibility,
    },
    actions: {
      openSettings: (event) => openSettings(event.currentTarget),
      hostFeeds: { label: appName, feeds: hostFeeds, onAdd: (id) => {
        const feed = hostFeeds.find((candidate) => candidate.id === id);
        if (feed) features.sources.addToActiveScene(createSource('host-feed', loaded.project.output, feed.name, { hostFeedId: feed.id, captureAudioEnabled: feed.audible }));
      } },
      openNdiOutput: () => setNdiOutputDialogOpen(true),
      openSourceProperties,
      startSelectedDestinations: startOperatorDestinations,
      beginProviderOperation: providerOperations.begin,
      hasProviderOperations: providerOperations.hasOperations,
      setActionError,
      startPreviewPlayback: previewAudition.start,
      togglePreviewPlayback: previewAudition.toggle,
      restartPreviewPlayback: previewAudition.restart,
      stopPreviewPlayback: previewAudition.stop,
    },
  } : null;

  const remoteSource: RemoteStudioSourceValue | null = workbenchContext && {
    ...workbenchContext, features: ownFeatures, programCanvasRef, runInternal,
    ndiAvailable: Boolean(api.ndi), defaultNdiName: `${appName} Program`,
  };

  const studio: StreamStudioContextValue = {
    api, appName, platform, ready, loadingError: workspace.loadingError, retryLoad: workspace.retryLoad,
    appMenus, hotkeys,
    settings: {
      open: settingsOpen, openerRef: settingsOpenerRef, close: () => setSettingsOpen(false),
      videoEncoderOptions, systemVideoEncoder, monitorDeviceSelectionSupported,
    },
    fileDrop: { isDragActive, handlers: fileDropHandlers },
    programCanvasRef,
    monitor: loaded ? {
      previewCanvasRef, programHost, runtimeProgramProject: runtimeProgramProject!, runtimeOutgoingProject, runtimeSources,
      previewMediaSourceIds, mediaElements: mediaElements.current,
      slides: { sources: availableSlideSources, selected: slideControlSource, onSelect: setSlideTargetSessionId },
      modifierLabel: platform === 'darwin' ? '⌘' : 'Ctrl',
    } : null,
    openSettings,
    registerChannelList,
    setWindowShortcutsEnabled: (enabled) => { windowShortcutsEnabled.current = enabled; },
  };

  return (
    <StreamStudioContext.Provider value={studio}>
      <WorkbenchProvider value={workbenchContext}>
        <ActionNotifications message={actionFeedback.message} sequence={actionFeedback.sequence} />
        <PresentationImportNotification progress={sources.sourceMenuOpen ? null : sources.presentationProgress} />
        {/* Where the Program canvas rests while no monitor shows it. Off the visible page, not hidden: it keeps its full size, and its full frame rate while an output reads it. */}
        <div ref={programHost.parkingRef} className="program-offscreen" aria-hidden="true" />
        {loaded && <>
          {multiview.previewCaptureActive && <PreviewOutputCanvas ref={previewOutputCanvasRef} />}
          <ProgramHostPortal host={programHost}>
            <CanvasComposition ref={programCanvasRef} project={runtimeProgramProject!} minFrameRate={displayFrameRate}
              sending={ndi.sending || streaming.streamingStartedAt !== null || replayBuffer.replayBufferStartedAt !== null
                || (recording.recordingStartedAt !== null && recording.recordingPausedAt === null)}
              scene={runtimeProgramProject!.scenes.find((scene) => scene.id === loaded.liveScene.id)!}
              outgoingProject={runtimeOutgoingProject ?? undefined}
              outgoingScene={runtimeOutgoingProject?.scenes.find((scene) => scene.id === program.outgoingScene?.id)}
              videoElements={videoElements.current} imageElements={imageElements.current}
              transition={scenes.transition} onTransitionEnd={scenes.finishTransition} />
          </ProgramHostPortal>
          <RuntimeVideoBank key={workspace.activeCollectionId} sources={mountedSources} referencedSourceIds={referencedSourceIds}
            runtimes={capture.runtimesSnapshot} elements={videoElements.current} mediaElements={mediaElements.current}
            images={imageElements.current} activeSourceIds={activeSourceIds} programSourceIds={programSourceIds}
            playbackSourceIds={retainedSourceIds} slideshowPlaybackSources={slideshowPlaybackSources}
            previewSourceIds={previewMediaSourceIds} previewAuditionSourceIds={previewAudition.auditionSourceIds}
            previewElements={previewAudition.elements} onPreviewMediaElement={previewAudition.registerElement}
            onPreviewMediaPlaybackState={previewAudition.updatePlaybackState}
            onSourceStatus={reportResourceStatus} onMediaElement={capture.connectMediaElement}
            onMediaPlaybackState={capture.onMediaPlaybackState} onBrowserElement={capture.onBrowserElement} />
          {multiviewWindowOpen && <div className="multiview-offscreen" aria-hidden="true">
            {loaded.project.scenes.slice(0, multiviewTileCapacityFor(loaded.project.scenes.length)).map((scene) => <CanvasComposition
              key={scene.id}
              ref={(canvas) => {
                if (canvas) multiview.multiviewCanvasesRef.current.set(scene.id, canvas);
                else multiview.multiviewCanvasesRef.current.delete(scene.id);
              }}
              project={runtimeDraftProject!}
              scene={runtimeDraftProject!.scenes.find((item) => item.id === scene.id)!}
              maxFrameRate={10}
              videoElements={videoElements.current}
              imageElements={imageElements.current}
              renderScale={0.2}
            />)}
          </div>}
          <OperatorAnnouncer project={loaded.project} />
          {recording.recoveryFiles.length > 0 && <RecoveryDialog files={recording.recoveryFiles}
            onRecover={(name) => void recording.recoverRecordingFile(name)} onDiscard={(name) => void recording.discardRecoveryFile(name)} onClose={recording.dismissRecoveryFiles} />}
          <AppDialogs
            appName={appName} ndiOutputDialogOpen={ndiOutputDialogOpen} setNdiOutputDialogOpen={setNdiOutputDialogOpen}
            shortcutsDialogOpen={shortcutsDialogOpen} setShortcutsDialogOpen={setShortcutsDialogOpen}
            aboutDialogOpen={aboutDialogOpen} setAboutDialogOpen={setAboutDialogOpen}
            appVersion={appVersion}
            videoEncoderOptions={videoEncoderOptions}
            systemVideoEncoder={systemVideoEncoder}
          />
        </>}
        <LiveFiguresProvider api={api} programCanvasRef={programCanvasRef} recording={recording} streaming={streaming}
          statsEnabled={runtimeStatsPolling === 'always' || channelListMounted || recording.recordingStartedAt !== null}
          frameRate={program.programProject?.output.frameRate ?? project?.output.frameRate ?? 30}>
          <RemoteStudioSourceContext.Provider value={remoteSource}>{children}</RemoteStudioSourceContext.Provider>
        </LiveFiguresProvider>
      </WorkbenchProvider>
    </StreamStudioContext.Provider>
  );
}
