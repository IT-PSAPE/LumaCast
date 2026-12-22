import { SourcesDock, type SourcesDockProps } from '../docks/sources-dock';
import type { AddSourceMenuActions } from '../docks/sources-dock-model';
import { canReferenceScene, flattenSourceLeaves, flattenSourceNodes, getVisibleSourceIdsForScenes, createDefaultTextStyle, desktopAudioCaptureModeForPlatform, supportsApplicationAudioCapture } from '@lumacast/stream-model';
import type { DesktopAudioCaptureMode, StreamPlatform, StreamProject, StreamScene, StreamSource } from '@lumacast/stream-model';
import { useMeteredSourceIds, type MeterLevels } from '../audio/meter-levels';
import { DEFAULT_CHROMA_KEY, DEFAULT_SOURCE_CROP, DEFAULT_SOURCE_FILTERS } from '../shared/source-factory';
import { getSourceRuntimeId, toRuntimeSource } from '../source/source-runtime';
import { createRuntimeProjector, projectRuntimeRecord } from '../canvas/runtime-projection';
import { mergeSourceStatuses, type SourceStatus } from '../source/source-availability';
import { dockGridColumn } from '../layout/workbench-layout';
import type { UseCaptureResult } from '../features/capture';
import type { UseSourcesResult } from '../features/sources';
import type { useNdi } from './use-ndi';
import type { useWorkbenchLayout } from '../features/workbench';
import type { CSSProperties } from 'react';
import { useWorkbenchContext } from './workbench-context';

type CaptureDockActions = Pick<UseCaptureResult,
  | 'inputDeviceOptions'
  | 'openCapturePicker'
  | 'addSystemAudioCapture'
  | 'openApplicationAudioPicker'
  | 'openInputDevicePicker'
  | 'switchInputDevice'
  | 'updateCameraAudioSettings'
  | 'toggleDesktopCaptureAudio'
  | 'updateCameraCaptureSettings'
>;

type NdiDockState = Pick<ReturnType<typeof useNdi>, 'retrySource' | 'sourceErrors'>;
type WorkbenchDockState = Pick<ReturnType<typeof useWorkbenchLayout>,
  'workbenchLayout' | 'visibleDockIds' | 'toggleDock' | 'resizerForDock' | 'dockDragOpacity'
>;

export interface SourcesDockRuntimeView {
  visibleEditorSources: readonly StreamSource[];
  visibleDraftSourceIds: ReadonlySet<string>;
  programSourceIds: ReadonlySet<string>;
  runtimes: ReadonlyMap<string, MediaStream>;
  mediaElements: ReadonlyMap<string, HTMLMediaElement>;
  galleryPreview?: {
    project: StreamProject;
    videoElements: Map<string, HTMLVideoElement>;
    imageElements: Map<string, HTMLImageElement>;
  };
  meterLevels: MeterLevels;
  mediaPlaybackStates: Record<string, { paused: boolean; ended: boolean }>;
  captureStatuses: Readonly<Record<string, SourceStatus>>;
  resourceStatuses: Readonly<Record<string, SourceStatus>>;
}

export interface SourcesDockContainerProps {
  project: StreamProject;
  activeScene: StreamScene;
  platform: StreamPlatform;
  desktopAudioMode: DesktopAudioCaptureMode;
  applicationAudioSupported: boolean;
  working: boolean;
  sourceFeature: UseSourcesResult;
  capture: CaptureDockActions;
  ndi: NdiDockState;
  runtime: SourcesDockRuntimeView;
  workbench: WorkbenchDockState;
  hostFeeds: NonNullable<AddSourceMenuActions['hostFeeds']>;
  onOpenNdiInput: () => void;
  onOpenSourceProperties: (sourceId: string) => void;
  /** Allow a host to display properties for a selected source in a referenced scene. */
  includeReferencedSourceProperties?: boolean;
  /** Draws the dock in the host's own panels; see `SourcesDockProps.chrome`. */
  chrome?: SourcesDockProps['chrome'];
}

export function createSourcesDockProps({
  project,
  activeScene,
  platform,
  desktopAudioMode,
  applicationAudioSupported,
  working,
  sourceFeature,
  capture,
  ndi,
  runtime,
  workbench,
  hostFeeds,
  onOpenNdiInput,
  onOpenSourceProperties,
  includeReferencedSourceProperties,
  chrome,
}: SourcesDockContainerProps): SourcesDockProps {
  const selectedSource = sourceFeature.selectedSource ?? (includeReferencedSourceProperties && sourceFeature.selectedSourceId
    && getVisibleSourceIdsForScenes(project.scenes, [activeScene.id]).has(sourceFeature.selectedSourceId)
    ? project.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)).find((source) => source.id === sourceFeature.selectedSourceId) ?? null
    : null);
  const referenceableScenes = project.scenes.filter((scene) => canReferenceScene(project.scenes, activeScene.id, scene.id));
  const ndiStatuses = Object.fromEntries(Object.entries(ndi.sourceErrors).map(([id, message]) => [id, { state: 'unavailable' as const, message }]));
  const sourceStatuses = projectRuntimeRecord(createRuntimeProjector(runtime.visibleEditorSources),
    mergeSourceStatuses(runtime.visibleEditorSources, runtime.captureStatuses, { ...runtime.resourceStatuses, ...ndiStatuses }));
  const visibleDockIds = workbench.visibleDockIds;
  const lastDockId = visibleDockIds[visibleDockIds.length - 1];
  const selectedFilters = { ...DEFAULT_SOURCE_FILTERS, ...selectedSource?.filters };
  const selectedTextStyle = selectedSource?.kind === 'text' ? selectedSource.textStyle ?? createDefaultTextStyle() : null;
  const selectedCrop = { ...DEFAULT_SOURCE_CROP, ...selectedSource?.crop };
  const selectedChromaKey = { ...DEFAULT_CHROMA_KEY, ...selectedSource?.chromaKey };

  return {
    chrome,
    style: {
      gridColumn: dockGridColumn(workbench.workbenchLayout, 'sources') ?? undefined,
      opacity: workbench.dockDragOpacity('sources'),
    } satisfies CSSProperties,
    divider: lastDockId === 'sources' ? 'none' : 'end',
    resizer: workbench.resizerForDock('sources'),
    onHide: () => workbench.toggleDock('sources'),
    sources: activeScene.sources,
    selectedSource,
    selectedSourceIds: sourceFeature.selectedSourceIds,
    collapsedGroupIds: sourceFeature.collapsedGroupIds,
    setCollapsedGroupIds: sourceFeature.setCollapsedGroupIds,
    meterLevels: runtime.meterLevels,
    sourceStatuses,
    onSelectSourceRow: sourceFeature.selectSourceRow,
    onSelectAllSources: sourceFeature.selectAllSources,
    onClearSourceSelection: sourceFeature.clearSourceSelection,
    onToggleSourceLock: sourceFeature.toggleSourceLock,
    onMoveSource: sourceFeature.moveSource,
    onUpdateSource: sourceFeature.updateSource,
    onOpenSourceProperties,
    onOpenSourceFilters: sourceFeature.selectSource,
    onMoveSourceTo: sourceFeature.moveSourceTo,
    onReorderSources: sourceFeature.onReorderSources,
    sourceMenuTriggerRef: sourceFeature.sourceMenuTriggerRef,
    sourceMenuOpen: sourceFeature.sourceMenuOpen,
    setSourceMenuOpen: sourceFeature.setSourceMenuOpen,
    sourceActionsTriggerRef: sourceFeature.sourceActionsTriggerRef,
    sourceActionsMenuOpen: sourceFeature.sourceActionsMenuOpen,
    setSourceActionsMenuOpen: sourceFeature.setSourceActionsMenuOpen,
    sourceActions: {
      sourceClipboardAvailable: sourceFeature.sourceClipboardAvailable,
      working,
      canGroupSelectedSources: sourceFeature.canGroupSelectedSources,
      onCopySource: sourceFeature.copySelectedSource,
      onPasteSource: () => void sourceFeature.pasteSource(),
      onGroupSources: sourceFeature.groupSelectedSources,
      onUngroupSource: sourceFeature.ungroupSelectedSource,
      onFitSource: sourceFeature.fitSource,
      onCenterSource: sourceFeature.centerSource,
      onStretchSource: sourceFeature.stretchSource,
      onResetTransform: sourceFeature.resetSourceTransform,
      onRemoveSelectedSource: sourceFeature.removeSelectedSource,
    },
    addSourceMenu: {
      reusableSources: sourceFeature.sourceMenuOpen ? project.scenes.flatMap(({ sources, name }) =>
        flattenSourceLeaves(sources).filter(({ kind }) => kind !== 'scene').map((source) => ({ source, sceneName: name }))) : [],
      onReuseSource: sourceFeature.reuseSource,
      project: runtime.galleryPreview?.project,
      previewElements: runtime.galleryPreview,
      hostFeeds: { ...hostFeeds, onAdd: (id) => { sourceFeature.setSourceMenuOpen(false); hostFeeds.onAdd(id); } },
      onAddNdi: () => { sourceFeature.setSourceMenuOpen(false); onOpenNdiInput(); },
      desktopAudioMode,
      applicationAudioSupported,
      onOpenCapturePicker: (kind, targetSourceId) => void capture.openCapturePicker(kind, targetSourceId),
      onAddSystemAudioCapture: (targetSourceId) => void capture.addSystemAudioCapture(targetSourceId),
      onOpenApplicationAudioPicker: (targetSourceId) => void capture.openApplicationAudioPicker(targetSourceId),
      onAddCamera: () => void capture.openInputDevicePicker('camera'),
      onAddMicrophone: () => void capture.openInputDevicePicker('microphone'),
      onAddMedia: (kind) => void sourceFeature.addMedia(kind),
      onAddSlideshow: () => void sourceFeature.addSlideshow(),
      onAddPresentation: () => void sourceFeature.addPresentation(),
      onOpenBrowserDialog: () => { sourceFeature.setSourceMenuOpen(false); sourceFeature.setBrowserDialogOpen(true); },
      onAddText: sourceFeature.addText,
      onAddColor: sourceFeature.addColor,
      referenceableScenes,
      onAddSceneReference: sourceFeature.addSceneReference,
    },
    properties: {
      onReconnectNdi: (source) => ndi.retrySource(getSourceRuntimeId(toRuntimeSource(source))),
      project,
      activeSceneId: activeScene.id,
      referenceableScenes,
      platform,
      working,
      desktopAudioMode,
      inputDeviceOptions: capture.inputDeviceOptions,
      runtimesSnapshot: runtime.runtimes,
      mediaElements: runtime.mediaElements,
      mediaPlaybackStates: runtime.mediaPlaybackStates,
      playbackInProgram: selectedSource !== null && runtime.visibleDraftSourceIds.has(selectedSource.id)
        && runtime.programSourceIds.has(getSourceRuntimeId(selectedSource)),
      textStyle: selectedTextStyle,
      filters: selectedFilters,
      crop: selectedCrop,
      chromaKey: selectedChromaKey,
      hasAudioMeter: selectedSource !== null && runtime.meterLevels.get()[selectedSource.id] !== undefined,
      // Removing a selection is scoped to the active scene.
      onRemove: sourceFeature.selectedSource ? sourceFeature.removeSelectedSource : undefined,
      onUpdateSource: sourceFeature.updateSource,
      onUpdateTextStyle: sourceFeature.updateTextStyle,
      onSwitchInputDevice: (source, deviceId) => void capture.switchInputDevice(source, deviceId),
      onUpdateCameraAudioSettings: (source, settings) => void capture.updateCameraAudioSettings(source, settings),
      onToggleDesktopCaptureAudio: (source, enabled) => void capture.toggleDesktopCaptureAudio(source, enabled),
      onUpdateCameraCaptureSettings: (source, settings) => void capture.updateCameraCaptureSettings(source, settings),
      onAddSystemAudioCapture: (targetSourceId) => void capture.addSystemAudioCapture(targetSourceId),
      onOpenApplicationAudioPicker: (targetSourceId) => void capture.openApplicationAudioPicker(targetSourceId),
      onOpenCapturePicker: (kind, targetSourceId) => void capture.openCapturePicker(kind, targetSourceId),
      onUpdateCaptureCursorMode: sourceFeature.updateCaptureCursorMode,
      onUpdateSourceTransform: sourceFeature.updateSourceTransform,
      onFitSource: sourceFeature.fitSource,
      onCenterSource: sourceFeature.centerSource,
      onResetTransform: sourceFeature.resetSourceTransform,
      onTogglePlayback: sourceFeature.toggleMediaPlayback,
      onRestartPlayback: sourceFeature.restartMediaPlayback,
      onStopPlayback: sourceFeature.stopMediaPlayback,
      onMoveSlideshowImage: sourceFeature.moveSlideshowImage,
      onRemoveSlideshowImage: sourceFeature.removeSlideshowImage,
      onAddSlideshowImage: (sourceId) => void sourceFeature.addSlideshowImage(sourceId),
      onUpdateBrowserAudio: sourceFeature.updateBrowserAudio,
      onUpdateSourceSettings: sourceFeature.updateSourceSettings,
      onUpdateSourceMonitoring: sourceFeature.updateSourceMonitoring,
      onUpdateSourceAudioTrack: sourceFeature.updateSourceAudioTrack,
      onUpdateSourceAudioFilters: sourceFeature.updateSourceAudioFilters,
      onUpdateSourceFilters: sourceFeature.updateSourceFilters,
      onUpdateSourceCrop: sourceFeature.updateSourceCrop,
      onUpdateSourceChromaKey: sourceFeature.updateSourceChromaKey,
    },
  };
}

export function SourcesDockContainer(props: SourcesDockContainerProps) {
  // `hasAudioMeter` is read while building the props; render again when a source gains or loses its meter.
  useMeteredSourceIds(props.runtime.meterLevels);
  return <SourcesDock {...createSourcesDockProps(props)} />;
}

/** The sources dock wired to the workbench context. Pass `chrome` to draw it in an app's own panels. */
export function ConnectedSourcesDock({ chrome, includeReferencedSourceProperties }: {
  chrome?: SourcesDockProps['chrome'];
  includeReferencedSourceProperties?: boolean;
}) {
  const { platform, working, workbench, features, runtime, actions } = useWorkbenchContext();
  const { project, activeScene, runtimeDraftProject, visibleEditorSources, visibleDraftSourceIds, programSourceIds,
    editorRuntimes, editorMediaElements, editorMeterLevels, editorMediaPlaybackStates, resourceStatuses, videoElements, imageElements } = runtime;
  const { sources, capture, ndi } = features;
  return <SourcesDockContainer
    project={project}
    activeScene={activeScene}
    platform={platform}
    desktopAudioMode={desktopAudioCaptureModeForPlatform(platform)}
    applicationAudioSupported={supportsApplicationAudioCapture(platform)}
    working={working}
    sourceFeature={sources}
    capture={capture}
    ndi={ndi}
    runtime={{
      visibleEditorSources,
      visibleDraftSourceIds,
      programSourceIds,
      runtimes: editorRuntimes,
      mediaElements: editorMediaElements,
      galleryPreview: { project: runtimeDraftProject, videoElements, imageElements },
      meterLevels: editorMeterLevels,
      mediaPlaybackStates: editorMediaPlaybackStates,
      captureStatuses: capture.sourceStatuses,
      resourceStatuses,
    }}
    workbench={workbench}
    hostFeeds={actions.hostFeeds}
    onOpenNdiInput={actions.openNdiInput}
    onOpenSourceProperties={actions.openSourceProperties}
    includeReferencedSourceProperties={includeReferencedSourceProperties}
    chrome={chrome}
  />;
}
