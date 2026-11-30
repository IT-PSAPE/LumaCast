import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Button, Tooltip, TooltipProvider } from '@lumacast/ui';
import { ArrowSquareOut, FilmSlate, GearSix, Broadcast } from '@phosphor-icons/react';
import { CanvasComposition } from './canvas/canvas-composition';
import { RuntimeVideoBank } from './canvas/runtime-video-bank';
import { resetSlidePlaybackStore } from './source/slideshow';
import { resolveSlideControlSource, slideControlSources } from './source/slide-control-sources';
import { TitleBar } from './chrome/title-bar';
import { LiveIndicator } from './chrome/live-indicator';
import { OperatorAnnouncer } from './chrome/operator-announcer';
import { RecoveryDialog } from './dialogs/recovery-dialog';
import { AppStatusBar } from './application/app-status-bar';
import { AppDialogs } from './application/app-dialogs';
import { MonitorStage } from './application/monitor-stage';
import { SettingsDialogContainer } from './application/settings-dialog-container';
import { useAppCommands } from './application/use-app-commands';
import { useEditorRuntimes } from './application/use-editor-runtimes';
import { useNdi } from './application/use-ndi';
import { useProviderOperations } from './application/use-provider-operations';
import { WorkbenchDocks } from './application/workbench-docks';
import { WorkbenchProvider, type WorkbenchContextValue } from './application/workbench-context';
import { supportsAudioOutputSelection } from './audio/monitor-device-routing';
import { multiviewTileCapacityFor } from './popout/multiview-window';
import { ActionNotifications } from './action-notifications';
import { getSourceRuntimeId } from './source/source-runtime';
import type { SourceStatus } from './source/source-availability';
import { formatElapsed } from './shared/format-elapsed';
import { recordingElapsedTime } from './output/recording-controls';
import { getVisibleSourceIdsForScenes } from '../shared/scene-reference-graph';
import { workbenchRowsTemplate } from './layout/workbench-layout';
import {
  isVideoEncoderAvailableOnPlatform, supportsDisplayCaptureSystemAudio, systemVideoEncoderForPlatform,
} from '../shared/platform-capabilities';
import { VIDEO_ENCODER_OPTIONS } from '../shared/desktop-api';

import { useWorkspace } from './features/workspace';
import { useCapture } from './features/capture';
import { FileDropOverlay, useFileDrop, useSources } from './features/sources';
import { useProgram, useRuntimeScopes, useScenes } from './features/scenes';
import { usePreviewAudition } from './features/media';
import { useMultiview } from './features/multiview';
import { useRecording } from './features/recording';
import { useStreaming } from './features/streaming';
import { useReplayBuffer } from './features/replay-buffer';
import { useWorkbenchLayout } from './features/workbench';
import { useRuntimeStats } from './features/status';

// Populated only if the build defines it (no current Vite config does); the
// About dialog falls back to the product name alone when it's absent.
const appVersion = import.meta.env.PACKAGE_VERSION as string | undefined;

export function App() {
  const api = window.streamApi;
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
  const [clockNow, setClockNow] = useState(Date.now());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsDialogOpen, setShortcutsDialogOpen] = useState(false);
  const [aboutDialogOpen, setAboutDialogOpen] = useState(false);
  const [ndiDialog, setNdiDialog] = useState<'input' | 'output' | null>(null);
  const [slideTargetSessionId, setSlideTargetSessionId] = useState<string | null>(null);

  const settingsOpenerRef = useRef<HTMLButtonElement | null>(null);
  const programCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const videoElements = useRef(new Map<string, HTMLVideoElement>());
  const mediaElements = useRef(new Map<string, HTMLMediaElement>());
  const imageElements = useRef(new Map<string, HTMLImageElement>());
  // Async capture restoration reads the latest owner scope before attaching.
  const activeSourceIdsRef = useRef<Set<string>>(new Set());

  const [multiviewWindowOpen, setMultiviewWindowOpen] = useState(false);
  const [resourceStatuses, setResourceStatuses] = useState<Record<string, SourceStatus>>({});
  const [visibleThumbnailSceneIds, setVisibleThumbnailSceneIds] = useState<ReadonlySet<string>>(new Set());
  const reportThumbnailVisibility = useCallback((sceneId: string, visible: boolean) => {
    setVisibleThumbnailSceneIds((current) => {
      if (current.has(sceneId) === visible) return current;
      const next = new Set(current);
      if (visible) next.add(sceneId); else next.delete(sceneId);
      return next;
    });
  }, []);
  const workbench = useWorkbenchLayout();

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);

  const workspace = useWorkspace({
    api,
    setActionError,
    working,
    setWorking,
    isOutputActive: () => recording.isActive() || streaming.isActive() || replayBuffer.isActive(),
    onWorkspaceChanging: () => {
      capture.resetForWorkspaceChange();
      program.resetForWorkspaceChange();
      resetSlidePlaybackStore();
      setSlideTargetSessionId(null);
      setResourceStatuses({});
      setVisibleThumbnailSceneIds(new Set());
      sources.resetForWorkspaceChange();
      scenes.resetForWorkspaceChange();
      streaming.setStreamDialogOpen(false);
    },
  });
  const { project, setProjectValue, allSources, projectRef } = workspace;
  const workspaceKey = `${workspace.activeCollectionId ?? ''}:${workspace.activeProfileId ?? ''}`;

  const program = useProgram({ project, workspaceKey });
  const {
    activeScene, liveScene, runtimeDraftProject, runtimeProgramProject, runtimeOutgoingProject,
    draftOriginIds, programOriginIds, runtimeSources, referencedSourceIds,
    visibleDraftSourceIds, visibleEditorRuntimeSources, programSourceIds, previewMediaSourceIds,
    retainedSourceIds, slideshowPlaybackSources,
  } = useRuntimeScopes(project, program);
  const runtimeSourcesRef = useRef(runtimeSources);
  runtimeSourcesRef.current = runtimeSources;
  useEffect(() => {
    const ownedIds = new Set(runtimeSources.map((source) => source.id));
    setResourceStatuses((current) => Object.keys(current).some((id) => !ownedIds.has(id))
      ? Object.fromEntries(Object.entries(current).filter(([id]) => ownedIds.has(id))) : current);
  }, [runtimeSources]);
  const runtimeProjectRef = useRef(runtimeDraftProject);
  runtimeProjectRef.current = runtimeDraftProject;
  const reportResourceStatus = useCallback((sourceId: string, status: SourceStatus) => {
    setResourceStatuses((current) => current[sourceId]?.state === status.state && current[sourceId]?.message === status.message
      ? current : { ...current, [sourceId]: status });
  }, []);

  // Thumbnail capture, Program playback, and audio output have distinct scopes.
  const activeSourceIds = useMemo(() => {
    const ids = new Set(retainedSourceIds);
    if (runtimeDraftProject) {
      const sceneIds = [runtimeDraftProject.activeSceneId];
      if (multiviewWindowOpen) sceneIds.push(...runtimeDraftProject.scenes.slice(0, multiviewTileCapacityFor(runtimeDraftProject.scenes.length)).map((scene) => scene.id));
      if (workbench.visibleDockIds.includes('scenes')) sceneIds.push(...visibleThumbnailSceneIds);
      for (const id of getVisibleSourceIdsForScenes(runtimeDraftProject.scenes, sceneIds)) ids.add(id);
    }
    return ids;
  }, [runtimeDraftProject, retainedSourceIds, workbench.visibleDockIds, multiviewWindowOpen, visibleThumbnailSceneIds]);
  activeSourceIdsRef.current = activeSourceIds;

  const capture = useCapture({
    api, project: runtimeDraftProject, projectRef: runtimeProjectRef,
    allSources: runtimeSources, allSourcesRef: runtimeSourcesRef,
    liveScene: runtimeProgramProject?.scenes.find((scene) => scene.id === liveScene?.id) ?? null,
    programProject: runtimeProgramProject, programSourceIds, programSourceOriginIds: programOriginIds, retainedSourceIds, activeSourceIds, activeSourceIdsRef,
    setActionError, working, setWorking, displayCaptureSystemAudio, imageElements,
    closeSourceMenu: () => sources.setSourceMenuOpen(false),
    addToActiveScene: (source) => sources.addToActiveScene(source),
    updateSource: (sourceId, update) => {
      const originId = runtimeSourcesRef.current.find((source) => source.id === sourceId)?.originSourceId ?? sourceId;
      sources.updateSource(originId, (current) => {
        const updated = { ...update(current) } as typeof current & { originSourceId?: string };
        delete updated.originSourceId;
        return { ...updated, id: originId };
      });
    },
  });
  const ndiActiveIds = useMemo(() => new Set([...activeSourceIds, ...retainedSourceIds]), [activeSourceIds, retainedSourceIds]);
  const ndi = useNdi({ api: api.ndi, sources: runtimeSources, activeIds: ndiActiveIds, capture,
    programCanvas: programCanvasRef, project: program.programProject, onError: setActionError });
  const previewAudition = usePreviewAudition({
    sources: visibleEditorRuntimeSources, previewSourceIds: previewMediaSourceIds,
    previewOriginSourceIds: draftOriginIds, scopeKey: workspaceKey, onError: setActionError,
  });
  const editor = useEditorRuntimes(visibleEditorRuntimeSources, capture, {
    videoElements, mediaElements, imageElements,
    previewMediaElements: previewAudition.elements, previewMediaPlaybackStates: previewAudition.playbackStates,
  });

  const sources = useSources({
    api, project, projectRef, workspaceKey, allSources, activeScene, liveScene, setProjectValue, setActionError, working, setWorking,
    videoElements: editor.videoElements, imageElements: editor.imageElements, mediaElements: editor.mediaElements, programSourceIds,
    runtimes: editor.runtimes, mixer: capture.mixer, applicationAudioInputs: editor.applicationAudioInputs,
    applicationAudioSessions: editor.applicationAudioSessions, attachRuntime: capture.attachRuntime, stopRuntime: capture.stopRuntime,
    startApplicationAudioRuntime: capture.startApplicationAudioRuntime, startSystemAudioRuntime: capture.startSystemAudioRuntime,
    clearNoiseSuppressionPreference: capture.clearNoiseSuppressionPreference,
  });
  const { isDragActive, ...fileDropHandlers } = useFileDrop({
    target: activeScene ? { sceneId: activeScene.id, workspaceKey } : null,
    onDropFiles: sources.addDroppedFiles,
    disabled: working,
  });
  const availableSlideSources = useMemo(() => slideControlSources(project, program.programProject, program.programSceneId),
    [project, program.programProject, program.programSceneId]);
  const slideControlSource = resolveSlideControlSource(availableSlideSources, slideTargetSessionId);
  useEffect(() => {
    if (slideControlSource) setSlideTargetSessionId(getSourceRuntimeId(slideControlSource));
  }, [slideControlSource]);
  useEffect(() => () => resetSlidePlaybackStore(), []);

  const scenes = useScenes({
    project, setProjectValue, setActionError, working, setWorking, selectSource: sources.selectSource,
    programSceneId: program.programSceneId, canTransition: program.canTransition, commitProgram: program.commitProgram, finishProgramTransition: program.finishOutgoingProgram,
    sceneRuntimePort: capture.createSceneRuntimePort(visibleDraftSourceIds),
  });

  const multiview = useMultiview({
    project, projectRef, programSceneId: program.programSceneId, programFrameRate: program.programProject?.output.frameRate ?? null,
    previewCanvasRef, programCanvasRef, chooseScene: scenes.chooseScene, transitionToScene: scenes.transitionToScene, setActionError,
    multiviewWindowOpen, setMultiviewWindowOpen,
  });

  const recording = useRecording({ api, project: program.programProject, programCanvasRef, ensureMixer: capture.ensureMixer, setActionError, working, setWorking });
  const streaming = useStreaming({ api, project: program.programProject, programCanvasRef, ensureMixer: capture.ensureMixer, setActionError });
  const startSelectedDestinations = () => {
    if (providerOperations.hasOperations()) {
      setActionError('Finish connecting or creating destinations before starting.');
      return;
    }
    streaming.startSelectedDestinations();
  };
  const replayBuffer = useReplayBuffer({ api, project: program.programProject, programCanvasRef, ensureMixer: capture.ensureMixer, setActionError, working, setWorking });

  const runtimeStats = useRuntimeStats({ api });

  const openSettingsDialog = () => {
    setSettingsOpen(true);
    void capture.refreshAudioOutputDevices();
  };
  const openSettings = (event: ReactMouseEvent<HTMLButtonElement>) => {
    settingsOpenerRef.current = event.currentTarget;
    openSettingsDialog();
  };

  // Shared by the Mixer and Sources docks' "Properties"/gear actions: select
  // the source, and reveal the Sources dock (which hosts the properties
  // panel) if hidden.
  const openSourceProperties = (sourceId: string) => {
    sources.selectSource(sourceId);
    if (!workbench.visibleDockIds.includes('sources')) workbench.toggleDock('sources');
  };

  const { hotkeys, appMenus } = useAppCommands({
    api, platform, workbench, multiviewWindowOpen, setActionError, openSettings: openSettingsDialog, startSelectedDestinations,
    setAboutDialogOpen, setShortcutsDialogOpen,
    features: { workspace, sources, scenes, multiview, recording, streaming, replayBuffer },
  });

  if (!project || !activeScene || !liveScene) return <TooltipProvider>
    <main className="app-shell app-shell--loading">
      <TitleBar platform={platform} menuMode={platform === 'darwin' ? 'native' : 'hamburger'} title="LumaStream" menus={appMenus} />
      {workspace.loadingError ? <section className="fatal" aria-labelledby="workspace-load-error">
        <div className="fatal-mark"><Broadcast className="size-icon-lg" /></div>
        <h1 id="workspace-load-error">Stream could not start</h1>
        <p role="alert">{workspace.loadingError}</p>
        <Button onClick={workspace.retryLoad}>Retry</Button>
      </section> : <section className="loading" aria-live="polite">
        <div className="brand-pulse"><Broadcast className="size-icon-lg" /></div><span>Starting Stream</span>
      </section>}
    </main>
  </TooltipProvider>;

  const duration = formatElapsed(recording.recordingStartedAt === null ? 0 : recordingElapsedTime(clockNow, recording.recordingPausedAt, recording.recordingAccumulatedPauseMs) - recording.recordingStartedAt, 'full');
  const streamDuration = formatElapsed(streaming.streamingStartedAt === null ? 0 : clockNow - streaming.streamingStartedAt, 'full');
  const visibleDockIds = workbench.visibleDockIds;

  const workbenchContext: WorkbenchContextValue = {
    api, platform, working, workbench,
    features: { workspace, sources, capture, scenes, program, multiview, recording, streaming, replayBuffer, ndi },
    runtime: {
      project,
      activeScene,
      liveScene,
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
      clockNow,
      recordingDuration: duration,
      providerOperationCount: providerOperations.count,
      onThumbnailVisibilityChange: reportThumbnailVisibility,
    },
    actions: {
      openSettings,
      openNdiInput: () => setNdiDialog('input'),
      openNdiOutput: () => setNdiDialog('output'),
      openSourceProperties,
      startSelectedDestinations,
      beginProviderOperation: providerOperations.begin,
      hasProviderOperations: providerOperations.hasOperations,
      setActionError,
      startPreviewPlayback: previewAudition.start,
      togglePreviewPlayback: previewAudition.toggle,
      restartPreviewPlayback: previewAudition.restart,
      stopPreviewPlayback: previewAudition.stop,
    },
  };

  return (
    <TooltipProvider>
    <WorkbenchProvider value={workbenchContext}>
    <main className="app-shell" {...fileDropHandlers}>
      <ActionNotifications message={actionFeedback.message} sequence={actionFeedback.sequence} />
      <RuntimeVideoBank key={workspace.activeCollectionId} sources={runtimeSources} referencedSourceIds={referencedSourceIds}
        runtimes={capture.runtimesSnapshot} elements={videoElements.current} mediaElements={mediaElements.current}
        images={imageElements.current} activeSourceIds={activeSourceIds} programSourceIds={programSourceIds}
        playbackSourceIds={retainedSourceIds} slideshowPlaybackSources={slideshowPlaybackSources}
        previewSourceIds={previewMediaSourceIds} previewAuditionSourceIds={previewAudition.auditionSourceIds}
        previewElements={previewAudition.elements} onPreviewMediaElement={previewAudition.registerElement}
        onPreviewMediaPlaybackState={previewAudition.updatePlaybackState}
        onSourceStatus={reportResourceStatus} onMediaElement={capture.connectMediaElement}
        onMediaPlaybackState={capture.onMediaPlaybackState} onBrowserElement={capture.onBrowserElement} />
      {multiviewWindowOpen && <div className="multiview-offscreen" aria-hidden="true">
        {project.scenes.slice(0, multiviewTileCapacityFor(project.scenes.length)).map((scene) => <CanvasComposition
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
      <OperatorAnnouncer project={project} />
      <TitleBar platform={platform} menuMode={platform === 'darwin' ? 'native' : 'hamburger'} title="LumaStream" menus={appMenus}>
        <LiveIndicator streamStatus={streaming.streamStatus} streamDuration={streamDuration} reconnectCount={streaming.reconnectCount}
          recording={recording.recordingFinalizing ? 'finalizing' : recording.recordingStartedAt === null ? 'off' : recording.recordingPausedAt === null ? 'recording' : 'paused'}
          recordingDuration={duration} />
        <Button variant="ghost" size="sm" pressed={project.studioMode} disabled={scenes.transition !== null} onClick={scenes.toggleStudioMode}><FilmSlate className="size-icon-sm" />Studio Mode</Button>
        <Tooltip content="Open program projector"><Button.Icon variant="ghost" size="sm" label="Open program projector" onClick={() => multiview.openProjector('program')}><ArrowSquareOut /></Button.Icon></Tooltip>
        <Tooltip content="Settings"><Button.Icon variant="ghost" size="sm" label="Open settings" onClick={openSettings}><GearSix /></Button.Icon></Tooltip>
      </TitleBar>

      {settingsOpen && <SettingsDialogContainer
        openerRef={settingsOpenerRef}
        onClose={() => setSettingsOpen(false)}
        hotkeys={hotkeys}
        videoEncoderOptions={videoEncoderOptions}
        systemVideoEncoder={systemVideoEncoder}
        monitorDeviceSelectionSupported={monitorDeviceSelectionSupported}
      />}

      <section
        ref={workbench.workbenchRef}
        className={`workbench${workbench.workbenchResizing ? ` resizing-${workbench.workbenchResizing}` : ''}${workbench.dockDrag ? ' reordering' : ''}`}
        style={{ gridTemplateRows: workbenchRowsTemplate(workbench.workbenchLayout.bottomPanelHeight, visibleDockIds.length) ?? undefined }}
        onPointerDown={workbench.handleWorkbenchTitlePointerDown}
        onPointerMove={workbench.handleWorkbenchTitlePointerMove}
        onPointerUp={workbench.endDockDrag}
        onPointerCancel={workbench.endDockDrag}
      >
        <MonitorStage
          previewCanvasRef={previewCanvasRef}
          programCanvasRef={programCanvasRef}
          runtimeProgramProject={runtimeProgramProject!}
          runtimeOutgoingProject={runtimeOutgoingProject}
          runtimeSources={runtimeSources}
          previewMediaSourceIds={previewMediaSourceIds}
          mediaElements={mediaElements.current}
          slides={{ sources: availableSlideSources, selected: slideControlSource, onSelect: setSlideTargetSessionId }}
          modifierLabel={platform === 'darwin' ? '⌘' : 'Ctrl'}
        />
        <WorkbenchDocks />
      </section>
      {isDragActive && activeScene && <FileDropOverlay sceneName={activeScene.name} />}

      <AppStatusBar output={project.output} working={working} streamStatus={streaming.streamStatus} streamDuration={streamDuration}
        reconnectCount={streaming.reconnectCount} runtimeStats={runtimeStats.runtimeStats} streamHealth={streaming.streamHealth}
        recording={{ startedAt: recording.recordingStartedAt, pausedAt: recording.recordingPausedAt, finalizing: recording.recordingFinalizing, duration }} />

      {recording.recoveryFiles.length > 0 && <RecoveryDialog files={recording.recoveryFiles}
        onRecover={(name) => void recording.recoverRecordingFile(name)} onDiscard={(name) => void recording.discardRecoveryFile(name)} onClose={recording.dismissRecoveryFiles} />}

      <AppDialogs
        ndiDialog={ndiDialog} setNdiDialog={setNdiDialog}
        shortcutsDialogOpen={shortcutsDialogOpen} setShortcutsDialogOpen={setShortcutsDialogOpen}
        aboutDialogOpen={aboutDialogOpen} setAboutDialogOpen={setAboutDialogOpen}
        appVersion={appVersion}
        videoEncoderOptions={videoEncoderOptions}
        systemVideoEncoder={systemVideoEncoder}
      />
    </main>
    </WorkbenchProvider>
    </TooltipProvider>
  );
}
