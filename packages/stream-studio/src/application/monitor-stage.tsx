import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Button, Label, ResizeHandle, StatusDot, Tooltip } from '@lumacast/ui';
import { ArrowSquareOut, Cursor } from '@phosphor-icons/react';
import { BrowserInteractionOverlay } from '../canvas/browser-interaction';
import { CanvasComposition } from '../canvas/canvas-composition';
import { friendlyError } from '../shared/friendly-error';
import { MONITOR_TONES } from '../shared/monitor-tones';
import { fitPreviewSize, observeDevicePixelRatio, previewRenderScale } from '../canvas/preview-layout';
import { BOTTOM_PANEL_MIN_HEIGHT } from '../layout/workbench-layout';
import { outputRectFromCanvasRect } from '../canvas/output-scaling';
import { getSourceRuntimeId, type RuntimeProject } from '../source/source-runtime';
import { ProgramSlot } from './program-host';
import { getVisibleSourceIdsForScenes, type StreamScene } from '@lumacast/stream-model';
import { canResizeSourceTree, isSourceTransformableInTree, visibleSelectedSourceRoots } from '../source/source-selection';
import { ProgramControls } from './program-controls';
import { SelectionFrames } from './selection-frames';
import { useWorkbenchContext } from './workbench-context';
import { useMonitorSources } from './stream-studio-context';

const STAGE_LABEL = (monitor: string, sceneName: string) => `${monitor} canvas, ${sceneName}. Arrow keys move the selected source, Alt plus Arrow keys resize it, Shift for 10 pixel steps.`;

/** Largest-first fit of the monitor stage: padding and label height are constants of its CSS. */
export function monitorPreviewAvailableSize(stage: { clientWidth: number; clientHeight: number }, studioMode: boolean) {
  const horizontalPadding = studioMode ? 24 : 36;
  const horizontalGap = studioMode ? 12 : 0;
  return {
    width: (stage.clientWidth - horizontalPadding - horizontalGap) / (studioMode ? 2 : 1),
    height: stage.clientHeight - 24 - 20,
  };
}

/** What the studio shows in the monitor area: Preview and Program together, Program alone, or Preview alone and large. */
export type MonitorView = 'studio' | 'program' | 'preview';

interface MonitorModel {
  view: MonitorView;
  previewSize: { width: number; height: number };
  programSize: { width: number; height: number };
  previewCompositionScale: number;
  stageSnapGuides: ReactNode;
  selection: ReactNode;
  browserInteractionControl: ReactNode;
  interactionOverlay: (scene: RuntimeProject['scenes'][number]) => ReactNode;
}

const MonitorModelContext = createContext<MonitorModel | null>(null);

function useMonitorModel(): MonitorModel {
  const model = useContext(MonitorModelContext);
  if (!model) throw new Error('PreviewMonitor and ProgramMonitor must be used inside a MonitorFrame.');
  return model;
}

/**
 * The monitor area itself: it measures the room available, fits the monitors to it and supplies the selection,
 * snap guides and browser interaction they share. Put `PreviewMonitor` and/or `ProgramMonitor` inside.
 */
export function MonitorFrame({ view, centered = false, children }: { view?: MonitorView; centered?: boolean; children: ReactNode }) {
  const { api, features, runtime, actions, lockedReason } = useWorkbenchContext();
  const monitor = useMonitorSources();
  const { sources, workspace } = features;
  const { project, activeScene, runtimeDraftProject, imageElements } = runtime;
  const { setActionError } = actions;
  const resolvedView: MonitorView = view ?? (project.studioMode ? 'studio' : 'program');
  const sideBySide = resolvedView === 'studio';

  const monitorStageRef = useRef<HTMLDivElement>(null);
  const browserInteractionButtonRef = useRef<HTMLButtonElement>(null);
  const [previewSize, setPreviewSize] = useState({ width: 0, height: 0 });
  const [previewDevicePixelRatio, setPreviewDevicePixelRatio] = useState(1);
  const [browserInteract, setBrowserInteract] = useState(false);

  useEffect(() => {
    const monitorStage = monitorStageRef.current;
    if (!monitorStage) return;
    const updatePreviewSize = () => {
      const available = monitorPreviewAvailableSize(monitorStage, sideBySide);
      const nextSize = fitPreviewSize(available.width, available.height, project.output.width, project.output.height);
      setPreviewSize((current) => current.width === nextSize.width && current.height === nextSize.height ? current : nextSize);
    };
    const observer = new ResizeObserver(updatePreviewSize);
    observer.observe(monitorStage);
    window.addEventListener('resize', updatePreviewSize);
    const stopWatchingDevicePixelRatio = observeDevicePixelRatio((nextRatio) => {
      setPreviewDevicePixelRatio((current) => current === nextRatio ? current : nextRatio);
    });
    updatePreviewSize();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updatePreviewSize);
      stopWatchingDevicePixelRatio();
    };
  }, [sideBySide, project.output.width, project.output.height]);

  // Interaction is scoped to one selected browser source in one workspace.
  useEffect(() => { setBrowserInteract(false); }, [sources.selectedSourceId, project.activeSceneId, workspace.activeCollectionId, workspace.activeProfileId]);

  const selectedSourceFrames = visibleSelectedSourceRoots(activeScene.sources, sources.selectedSourceIds).map((source) => ({
    source,
    rect: outputRectFromCanvasRect(
      // The outline shows where a dragged copy lands; the picture stays with the original until then.
      { ...source.transform, x: source.transform.x + (sources.copyOffset?.x ?? 0), y: source.transform.y + (sources.copyOffset?.y ?? 0) },
      { width: project.output.baseWidth, height: project.output.baseHeight },
      { width: project.output.width, height: project.output.height },
    ),
  }));
  const canResizeSelectedSource = sources.selectedSourceIds.length === 1
    && selectedSourceFrames.length === 1
    && isSourceTransformableInTree(activeScene.sources, selectedSourceFrames[0]!.source.id)
    && canResizeSourceTree(selectedSourceFrames[0]!.source);
  const stageSnapGuides = sources.snapGuides.map((guide) => {
    const rect = outputRectFromCanvasRect(guide.axis === 'x'
      ? { x: guide.position, y: 0, width: 0, height: project.output.baseHeight }
      : { x: 0, y: guide.position, width: project.output.baseWidth, height: 0 },
    { width: project.output.baseWidth, height: project.output.baseHeight }, project.output);
    return <span key={`${guide.axis}:${guide.position}`} className={`source-snap-guide source-snap-guide--${guide.axis}`} aria-hidden="true"
      style={{ left: `${rect.x / project.output.width * 100}%`, top: `${rect.y / project.output.height * 100}%`,
        ...(guide.axis === 'x' ? { height: `${rect.height / project.output.height * 100}%` } : { width: `${rect.width / project.output.width * 100}%` }) }} />;
  });

  const programSize = fitPreviewSize(previewSize.width, previewSize.height, monitor.runtimeProgramProject.output.width, monitor.runtimeProgramProject.output.height);
  const previewCompositionScale = previewRenderScale(
    previewSize,
    { width: runtimeDraftProject.output.width, height: runtimeDraftProject.output.height },
    previewDevicePixelRatio,
  );
  const activeSceneVisibleSourceIds = getVisibleSourceIdsForScenes(project.scenes, [activeScene.id]);
  const selectedSource = sources.selectedSource;
  // Clicks and keys go to the page itself, which Program can be showing.
  const browserInteractionSourceId = !lockedReason && selectedSource?.kind === 'browser' && activeSceneVisibleSourceIds.has(selectedSource.id)
    ? getSourceRuntimeId(selectedSource, { width: project.output.baseWidth, height: project.output.baseHeight }) : null;
  const browserInteractionControl = browserInteractionSourceId && <Tooltip content="Interact with browser · Esc to exit"><Button.Icon ref={browserInteractionButtonRef} variant="ghost" size="sm"
    label="Interact with browser" pressed={browserInteract} onClick={() => setBrowserInteract((value) => !value)}><Cursor /></Button.Icon></Tooltip>;
  const exitBrowserInteraction = () => {
    setBrowserInteract(false);
    browserInteractionButtonRef.current?.focus();
  };
  const interactionOverlay = (scene: RuntimeProject['scenes'][number]) => browserInteract && !lockedReason && <BrowserInteractionOverlay scene={scene} output={project.output} selectedSourceId={browserInteractionSourceId}
    imageElements={imageElements} sendBrowserSourceInput={api.sendBrowserSourceInput} onExit={exitBrowserInteraction}
    onError={(error) => setActionError(`Browser interaction failed: ${friendlyError(error)}`)} />;
  const selection = <SelectionFrames frames={selectedSourceFrames} output={project.output} canResize={canResizeSelectedSource} primarySourceId={sources.selectedSourceId} modifierLabel={monitor.modifierLabel} />;

  const model: MonitorModel = { view: resolvedView, previewSize, programSize, previewCompositionScale, stageSnapGuides: <>{stageSnapGuides}</>, selection, browserInteractionControl, interactionOverlay };
  return (
    <MonitorModelContext.Provider value={model}>
      <div ref={monitorStageRef} className={`monitor-stage ${sideBySide ? 'studio' : ''} ${centered ? 'centered' : ''}`}>{children}</div>
    </MonitorModelContext.Provider>
  );
}

function stagePointerHandlers(sources: ReturnType<typeof useWorkbenchContext>['features']['sources'], scene: StreamScene) {
  const release = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.dataset.sourceDragging === String(event.pointerId)) delete event.currentTarget.dataset.sourceDragging;
    sources.handleStagePointerUp(event);
  };
  return {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (event.button !== 0) return;
      event.currentTarget.focus({ preventScroll: true });
      sources.handleStagePointerDown(event, scene);
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.dataset.sourceDragging = String(event.pointerId);
    },
    onPointerMove: sources.handleStagePointerMove,
    onPointerUp: release,
    onPointerCancel: release,
    onLostPointerCapture: release,
    onDoubleClick: (event: MouseEvent<HTMLDivElement>) => sources.handleStageDoubleClick(event, scene),
  };
}

/** The Preview monitor: the scene being edited, with selection frames, snap guides and browser interaction. */
export function PreviewMonitor() {
  const { features, runtime } = useWorkbenchContext();
  const monitor = useMonitorSources();
  const { sources, multiview } = features;
  const { activeScene, runtimeDraftProject, videoElements, imageElements, previewVideoElements } = runtime;
  const { previewSize, previewCompositionScale, stageSnapGuides, selection, browserInteractionControl, interactionOverlay } = useMonitorModel();
  const runtimePreviewScene = runtimeDraftProject.scenes.find((scene) => scene.id === activeScene.id)!;
  return (
    <div className="stage-panel">
      <div className="stage-label" style={{ width: previewSize.width }}>
        <div className="flex shrink-0 items-center gap-1"><StatusDot tone={MONITOR_TONES.preview} /><Label.sm tone="muted">PREVIEW</Label.sm></div>
        <Label.sm tone="secondary" className="ml-auto" data-stage-scene="">{activeScene.name}</Label.sm>
        {browserInteractionControl}
        <Tooltip content="Open preview projector"><Button.Icon variant="ghost" size="sm" label="Open preview projector" onClick={() => multiview.openProjector('preview')}><ArrowSquareOut /></Button.Icon></Tooltip>
      </div>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- role=application canvas with direct keyboard manipulation */}
      <div className="stage-surface outline-none" role="application" tabIndex={0}
        data-shortcut-panel="stream-canvas" data-stream-preview={activeScene.id}
        aria-label={STAGE_LABEL('Preview', activeScene.name)} style={{ ...previewSize, cursor: sources.copyOffset ? 'copy' : undefined }}
        {...stagePointerHandlers(sources, activeScene)}>
        <CanvasComposition ref={monitor.previewCanvasRef} project={runtimeDraftProject} scene={runtimePreviewScene} videoElements={videoElements} overlayVideoElements={previewVideoElements} imageElements={imageElements} renderScale={previewCompositionScale} />
        {stageSnapGuides}
        {interactionOverlay(runtimePreviewScene)}
        {selection}
      </div>
    </div>
  );
}

/**
 * The Program monitor. The Program canvas is not drawn here: the studio provider keeps it mounted and this monitor
 * only shows it, so mounting or unmounting a Program monitor never interrupts recording, streaming or NDI.
 * Shown alone (view `program`) it is also where the live scene is edited.
 */
export function ProgramMonitor() {
  const { features, runtime } = useWorkbenchContext();
  const monitor = useMonitorSources();
  const { sources } = features;
  const { liveScene } = runtime;
  const { view, programSize, stageSnapGuides, selection, browserInteractionControl, interactionOverlay } = useMonitorModel();
  const editable = view === 'program';
  const runtimeProgramScene = monitor.runtimeProgramProject.scenes.find((scene) => scene.id === liveScene.id)!;
  return (
    <div className="stage-panel program-panel">
      <div className="stage-label" style={{ width: programSize.width }}>
        <div className="flex shrink-0 items-center gap-1"><StatusDot tone={MONITOR_TONES.program} /><Label.sm tone="muted">PROGRAM</Label.sm></div>
        <Label.sm tone="secondary" className="ml-auto" data-stage-scene="">{liveScene.name}</Label.sm>
        {editable && browserInteractionControl}
      </div>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- role=application canvas with direct keyboard manipulation */}
      <div className="stage-surface outline-none" role="application" tabIndex={0}
        data-shortcut-panel={editable ? 'stream-canvas' : 'stream-program'}
        aria-label={editable ? STAGE_LABEL('Program', liveScene.name) : `Program monitor, ${liveScene.name}`} style={{ ...programSize, cursor: sources.copyOffset ? 'copy' : undefined }}
        {...(editable ? stagePointerHandlers(sources, liveScene) : {})}>
        <ProgramSlot host={monitor.programHost} />
        {editable && stageSnapGuides}
        {editable && interactionOverlay(runtimeProgramScene)}
        {editable && selection}
      </div>
    </div>
  );
}

/**
 * Monitors with the transition, media and slide controls under them and the bottom-panel resize handle. `view`
 * defaults to Preview and Program in Studio Mode and Program alone otherwise; `preview` shows the Preview alone
 * and large (scene editing) without the Program controls.
 */
export function MonitorStage({ view, centered, controls, resizeHandle = true }: {
  view?: MonitorView;
  /** Centre the monitors in the height left over. Defaults to the top. */
  centered?: boolean;
  /** Show the transition, media and slide controls under the monitors. Defaults to on for every view but `preview`. */
  controls?: boolean;
  /** Draw the bottom-panel resize handle. A host with its own panel splitter turns it off. */
  resizeHandle?: boolean;
}) {
  const { workbench, features, runtime, actions } = useWorkbenchContext();
  const monitor = useMonitorSources();
  const { scenes, program, capture } = features;
  const { project, programSourceIds, resourceStatuses } = runtime;
  const resolvedView: MonitorView = view ?? (project.studioMode ? 'studio' : 'program');
  const showControls = controls ?? resolvedView !== 'preview';
  return (
    <section className="monitor-dock">
      <MonitorFrame view={resolvedView} centered={centered}>
        {resolvedView !== 'program' && <PreviewMonitor />}
        {resolvedView !== 'preview' && <ProgramMonitor />}
      </MonitorFrame>
      {showControls && <ProgramControls
        studioMode={resolvedView !== 'program'}
        transition={{
          type: scenes.transitionType, setType: scenes.setTransitionType, color: scenes.transitionColor, setColor: scenes.setTransitionColor,
          ms: scenes.transitionMs, setMs: scenes.setTransitionMs, canTransition: program.canTransition(project.activeSceneId),
          onTransition: () => scenes.transitionScene(),
        }}
        media={{ sources: monitor.runtimeSources, programSourceIds, previewSourceIds: monitor.previewMediaSourceIds, elements: monitor.mediaElements,
          playbackStates: capture.mediaPlaybackStates, resourceStatuses, onError: actions.setActionError }}
        slides={monitor.slides}
      />}
      {/* Last in DOM order (visually it sits on the panel's bottom edge). */}
      {resizeHandle && <ResizeHandle
        orientation="vertical"
        variant="panel"
        reverse
        value={workbench.bottomPanelHeight ?? undefined}
        min={BOTTOM_PANEL_MIN_HEIGHT}
        label="Resize bottom panel"
        title="Drag or use Up and Down arrows to resize · double-click or Enter to reset"
        className="workbench-panel-resizer"
        onResizeStart={workbench.startPanelResize}
        onResizeMove={workbench.moveWorkbenchResize}
        onResizeEnd={workbench.endWorkbenchResize}
        onReset={workbench.resetPanelResize}
      />}
    </section>
  );
}
