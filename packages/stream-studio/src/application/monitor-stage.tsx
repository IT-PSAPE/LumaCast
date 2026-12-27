import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Button, Label, PointContextMenu, ResizeHandle, StatusDot, Tooltip, usePointContextMenu } from '@lumacast/ui';
import { Cursor } from '@phosphor-icons/react';
import { BrowserInteractionOverlay } from '../canvas/browser-interaction';
import { CanvasComposition } from '../canvas/canvas-composition';
import { friendlyError } from '../shared/friendly-error';
import { MONITOR_TONES } from '../shared/monitor-tones';
import { fitPreviewSize, observeDevicePixelRatio, previewRenderScale } from '../canvas/preview-layout';
import { BOTTOM_PANEL_MIN_HEIGHT } from '../layout/workbench-layout';
import { fitCanvasToOutput, outputRectFromCanvasRect } from '../canvas/output-scaling';
import { getSourceRuntimeId, type RuntimeProject } from '../source/source-runtime';
import { ProgramSlot } from './program-host';
import { getVisibleSourceIdsForScenes, type SourceTransform, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { DEFAULT_SOURCE_CROP } from '../shared/source-factory';
import { movableSelection } from '../source/source-arrange';
import { sourceSelectionBox, visibleSelectedSourceRoots } from '../source/source-selection';
import { rotateHandleSide, transformWithoutCrop } from '../source/source-transform';
import { buildCanvasMenuEntries } from './canvas-menu';
import { CanvasCropPicture } from './canvas-crop-picture';
import { CanvasTextEditor } from './canvas-text-editor';
import { ProgramControls } from './program-controls';
import { outputFrameStyle, SelectionFrames, type SelectionHandles } from './selection-frames';
import { useWorkbenchContext } from './workbench-context';
import { useMonitorSources } from './stream-studio-context';

const STAGE_LABEL = (monitor: string, sceneName: string) => `${monitor} canvas, ${sceneName}. Page Up and Page Down select a source, Enter edits its text or crop. Arrow keys move the selection, Alt plus Arrow keys resize it, Shift for 10 pixel steps.`;

/** How far the rotate handle stands from its box, in window pixels. Matches `--rotate-reach` in the styles. */
const ROTATE_REACH = 24;

const STAGE_LABEL_HEIGHT = 20;

/**
 * Largest-first fit of the monitor stage: padding, gap and label height are constants of its CSS. Two monitors stand
 * side by side, or Preview above Program where that shows them larger.
 */
export function fitMonitors(
  stage: { clientWidth: number; clientHeight: number }, output: { width: number; height: number }, twoMonitors: boolean, labelled = true,
) {
  const label = labelled ? STAGE_LABEL_HEIGHT : 0;
  const height = stage.clientHeight - 24;
  if (!twoMonitors) return { stacked: false, size: fitPreviewSize(stage.clientWidth - 36, height - label, output.width, output.height) };
  const width = stage.clientWidth - 24;
  const beside = fitPreviewSize((width - 12) / 2, height - label, output.width, output.height);
  const stacked = fitPreviewSize(width, (height - 12) / 2 - label, output.width, output.height);
  return stacked.width > beside.width ? { stacked: true, size: stacked } : { stacked: false, size: beside };
}

/** What the studio shows in the monitor area: Preview and Program together, Program alone, or Preview alone and large. */
export type MonitorView = 'studio' | 'program' | 'preview';

interface MonitorModel {
  view: MonitorView;
  previewSize: { width: number; height: number };
  programSize: { width: number; height: number };
  previewCompositionScale: number;
  /** Everything drawn over the canvas being edited: guides, outlines, handles and an open text or crop. */
  editing: ReactNode;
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
export function MonitorFrame({ view, centered = false, labelled = true, header, children }: {
  view?: MonitorView;
  centered?: boolean;
  /** Whether the monitors carry their name above the picture. */
  labelled?: boolean;
  /** Drawn above the monitor area, with access to what the monitors share. */
  header?: ReactNode;
  children: ReactNode;
}) {
  const { api, features, runtime, actions, lockedReason } = useWorkbenchContext();
  const monitor = useMonitorSources();
  const { sources, workspace } = features;
  const { project, activeScene, runtimeDraftProject, imageElements } = runtime;
  const { setActionError } = actions;
  const resolvedView: MonitorView = view ?? (project.studioMode ? 'studio' : 'program');
  const sideBySide = resolvedView === 'studio';

  const monitorStageRef = useRef<HTMLDivElement>(null);
  const browserInteractionButtonRef = useRef<HTMLButtonElement>(null);
  const [{ stacked, size: previewSize }, setLayout] = useState({ stacked: false, size: { width: 0, height: 0 } });
  const [previewDevicePixelRatio, setPreviewDevicePixelRatio] = useState(1);
  const [browserInteract, setBrowserInteract] = useState(false);

  useEffect(() => {
    const monitorStage = monitorStageRef.current;
    if (!monitorStage) return;
    const updatePreviewSize = () => {
      const next = fitMonitors(monitorStage, { width: project.output.width, height: project.output.height }, sideBySide, labelled);
      setLayout((current) => current.stacked === next.stacked && current.size.width === next.size.width && current.size.height === next.size.height ? current : next);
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
  }, [sideBySide, labelled, project.output.width, project.output.height]);

  // Interaction is scoped to one selected browser source in one workspace.
  useEffect(() => { setBrowserInteract(false); }, [sources.selectedSourceId, project.activeSceneId, workspace.activeCollectionId, workspace.activeProfileId]);

  const canvasSize = { width: project.output.baseWidth, height: project.output.baseHeight };
  const outputRect = (rect: { x: number; y: number; width: number; height: number }) => outputRectFromCanvasRect(rect, canvasSize, project.output);
  // The outline shows where a dragged copy lands; the picture stays with the original until then.
  const outlineRect = (transform: SourceTransform) => outputRect({
    ...transform, x: transform.x + (sources.copyOffset?.x ?? 0), y: transform.y + (sources.copyOffset?.y ?? 0),
  });
  const selectedSourceFrames = visibleSelectedSourceRoots(activeScene.sources, sources.selectedSourceIds)
    .map((source) => (sources.canvasEdit?.source.id === source.id ? sources.canvasEdit.source : source))
    .map((source) => ({ source, rect: outlineRect(source.transform) }));
  const stageSnapGuides = sources.snapGuides.map((guide) => {
    const rect = outputRect(guide.axis === 'x'
      ? { x: guide.position, y: 0, width: 0, height: canvasSize.height }
      : { x: 0, y: guide.position, width: canvasSize.width, height: 0 });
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

  const { canvasEdit, marquee, rotating } = sources;
  const canvasStyle = (transform: SourceTransform) => outputFrameStyle(outputRect(transform), transform.rotation ?? 0, project.output);
  const editingSize = resolvedView === 'program' ? programSize : previewSize;
  const displayScale = fitCanvasToOutput(canvasSize, project.output).scale * editingSize.width / project.output.width;
  const box = canvasEdit?.kind === 'text' ? null : sourceSelectionBox(activeScene.sources, sources.selectedSourceIds);
  const onlySource = box?.sourceIds.length === 1 ? selectedSourceFrames.find((frame) => frame.source.id === box.sourceIds[0])?.source : undefined;
  const boxTransform = rotating?.transform ?? (canvasEdit?.kind === 'crop' ? canvasEdit.source.transform : box?.transform);
  const handles: SelectionHandles | null = box && boxTransform ? {
    transform: { ...outlineRect(boxTransform), rotation: boxTransform.rotation },
    sourceId: onlySource?.id ?? null,
    rotateSide: rotating?.side ?? rotateHandleSide(boxTransform, canvasSize, ROTATE_REACH / displayScale),
    canCrop: onlySource !== undefined && !['group', 'text', 'color', 'scene'].includes(onlySource.kind),
    cropping: canvasEdit?.kind === 'crop',
  } : null;
  const editing = <>
    {stageSnapGuides}
    {canvasEdit?.kind === 'crop' && <CanvasCropPicture picture={canvasEdit.picture} pictureSize={canvasEdit.pictureSize} crop={canvasEdit.source.crop ?? DEFAULT_SOURCE_CROP}
      style={canvasStyle(transformWithoutCrop(canvasEdit.source.transform, canvasEdit.source.crop ?? DEFAULT_SOURCE_CROP, canvasEdit.pictureSize))} />}
    <SelectionFrames frames={selectedSourceFrames} output={project.output} handles={handles} modifierLabel={monitor.modifierLabel} />
    {marquee && <div className="selection-marquee" aria-hidden="true"
      style={canvasStyle({ x: marquee.left, y: marquee.top, width: marquee.right - marquee.left, height: marquee.bottom - marquee.top })} />}
    {canvasEdit?.kind === 'text' && <CanvasTextEditor key={canvasEdit.source.id} source={canvasEdit.source} style={canvasStyle(canvasEdit.source.transform)}
      scale={displayScale} isDarwin={api.platform === 'darwin'} onChange={sources.editSourceText} onCancel={sources.cancelSourceText} onDone={sources.endCanvasEdit} />}
  </>;

  const model: MonitorModel = { view: resolvedView, previewSize, programSize, previewCompositionScale, editing, browserInteractionControl, interactionOverlay };
  return (
    <MonitorModelContext.Provider value={model}>
      {header}
      <div ref={monitorStageRef} className={`monitor-stage ${sideBySide ? 'studio' : ''} ${stacked ? 'stacked' : ''} ${centered ? 'centered' : ''}`}>{children}</div>
    </MonitorModelContext.Provider>
  );
}

/** The right-click menu for the canvas being edited. Nothing opens while another operator holds the controls. */
function useCanvasMenu(scene: StreamScene) {
  const { features: { sources }, working, lockedReason } = useWorkbenchContext();
  const menu = usePointContextMenu();
  const [underPointer, setUnderPointer] = useState<StreamSource[]>([]);
  return {
    menu: <PointContextMenu open={menu.open} position={menu.position} label="Source canvas" onClose={menu.close}
      entries={menu.open ? buildCanvasMenuEntries(sources, movableSelection(scene.sources, sources.selectedSourceIds).length, working, underPointer) : []} />,
    onContextMenu(event: MouseEvent<HTMLDivElement>) {
      event.preventDefault();
      if (lockedReason) return;
      setUnderPointer(sources.handleStageContextMenu(event, scene));
      menu.show(event);
    },
  };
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
export function PreviewMonitor({ labelled = true }: { labelled?: boolean }) {
  const { features, runtime } = useWorkbenchContext();
  const monitor = useMonitorSources();
  const { sources } = features;
  const { activeScene, runtimeDraftProject, videoElements, imageElements, previewVideoElements } = runtime;
  const { previewSize, previewCompositionScale, editing, browserInteractionControl, interactionOverlay } = useMonitorModel();
  const canvasMenu = useCanvasMenu(activeScene);
  const runtimePreviewScene = runtimeDraftProject.scenes.find((scene) => scene.id === activeScene.id)!;
  return (
    <div className="stage-panel">
      {labelled && <div className="stage-label" style={{ width: previewSize.width }}>
        <div className="flex shrink-0 items-center gap-1"><StatusDot tone={MONITOR_TONES.preview} /><Label.sm tone="muted">PREVIEW</Label.sm></div>
        <Label.sm tone="secondary" className="ml-auto" data-stage-scene="">{activeScene.name}</Label.sm>
        {browserInteractionControl}
      </div>}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- role=application canvas with direct keyboard manipulation */}
      <div className="stage-surface outline-none" role="application" tabIndex={0}
        data-shortcut-panel="stream-canvas" data-stream-preview={activeScene.id}
        aria-label={STAGE_LABEL('Preview', activeScene.name)} style={{ ...previewSize, cursor: sources.copyOffset ? 'copy' : undefined }}
        {...stagePointerHandlers(sources, activeScene)} onContextMenu={canvasMenu.onContextMenu}>
        <CanvasComposition ref={monitor.previewCanvasRef} project={runtimeDraftProject} scene={runtimePreviewScene} videoElements={videoElements} overlayVideoElements={previewVideoElements} imageElements={imageElements} renderScale={previewCompositionScale} />
        {editing}
        {interactionOverlay(runtimePreviewScene)}
      </div>
      {canvasMenu.menu}
    </div>
  );
}

/**
 * The Program monitor. The Program canvas is not drawn here: the studio provider keeps it mounted and this monitor
 * only shows it, so mounting or unmounting a Program monitor never interrupts recording, streaming or NDI.
 * Shown alone (view `program`) it is also where the live scene is edited, unless `editable` is false.
 */
export function ProgramMonitor({ editable: allowed = true }: { editable?: boolean }) {
  const { features, runtime } = useWorkbenchContext();
  const monitor = useMonitorSources();
  const { sources } = features;
  const { liveScene } = runtime;
  const { view, programSize, editing, browserInteractionControl, interactionOverlay } = useMonitorModel();
  const canvasMenu = useCanvasMenu(liveScene);
  const editable = allowed && view === 'program';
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
        {...(editable ? { ...stagePointerHandlers(sources, liveScene), onContextMenu: canvasMenu.onContextMenu } : {})}>
        <ProgramSlot host={monitor.programHost} />
        {editable && editing}
        {editable && interactionOverlay(runtimeProgramScene)}
      </div>
      {editable && canvasMenu.menu}
    </div>
  );
}

/** The scene being edited on its own, filling the space it is given. `toolbar` stands above it, before the control for a selected web page. */
export function SceneEditorCanvas({ toolbar }: { toolbar: (browserInteractionControl: ReactNode) => ReactNode }) {
  return (
    <MonitorFrame view="preview" centered labelled={false} header={<MonitorModelContext.Consumer>{(model) => toolbar(model?.browserInteractionControl)}</MonitorModelContext.Consumer>}>
      <PreviewMonitor labelled={false} />
    </MonitorFrame>
  );
}

/** Program as a picture to look at, as wide as its container. It borrows the canvas from the Program monitor for as long as it is shown. */
export function ProgramPicture() {
  const { runtime: { liveScene } } = useWorkbenchContext();
  const { programHost, runtimeProgramProject: { output } } = useMonitorSources();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1">
        <StatusDot tone={MONITOR_TONES.program} /><Label.sm tone="muted">PROGRAM</Label.sm>
        <Label.sm tone="secondary" className="ml-auto">{liveScene.name}</Label.sm>
      </div>
      <div role="img" aria-label={`Program monitor, ${liveScene.name}`} className="w-full overflow-clip bg-black" style={{ aspectRatio: `${output.width} / ${output.height}` }}>
        <ProgramSlot host={programHost} />
      </div>
    </div>
  );
}

/**
 * Monitors with the transition, media and slide controls under them and the bottom-panel resize handle. `view`
 * defaults to Preview and Program in Studio Mode and Program alone otherwise; `preview` shows the Preview alone
 * and large (scene editing) without the Program controls.
 */
export function MonitorStage({ view, centered, controls, programEditable = true, resizeHandle = true }: {
  view?: MonitorView;
  /** Centre the monitors in the height left over. Defaults to the top. */
  centered?: boolean;
  /** Show the transition, media and slide controls under the monitors. Defaults to on for every view but `preview`. */
  controls?: boolean;
  /**
   * Whether Program, shown alone, is also where the live scene is edited. Off, Program is only watched, and the
   * transition controls appear with Preview.
   */
  programEditable?: boolean;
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
        {resolvedView !== 'preview' && <ProgramMonitor editable={programEditable} />}
      </MonitorFrame>
      {showControls && <ProgramControls
        studioMode={resolvedView !== 'program'}
        showTransition={programEditable || resolvedView !== 'program'}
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
