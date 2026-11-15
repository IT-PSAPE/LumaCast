import { useEffect, useRef, useState, type RefObject } from 'react';
import { Button, StatusDot } from '@lumacast/ui';
import { ExternalLink, MousePointer2 } from 'lucide-react';
import { BrowserInteractionOverlay } from '../canvas/browser-interaction';
import { CanvasComposition } from '../canvas/canvas-composition';
import { friendlyError } from '../shared/friendly-error';
import { fitPreviewSize, observeDevicePixelRatio, previewRenderScale } from '../canvas/preview-layout';
import { BOTTOM_PANEL_MIN_HEIGHT } from '../layout/workbench-layout';
import { outputRectFromCanvasRect } from '../canvas/output-scaling';
import { getSourceRuntimeId, type RuntimeProject, type RuntimeSource } from '../source/source-runtime';
import { getVisibleSourceIdsForScenes } from '../../shared/scene-reference-graph';
import { canResizeSourceTree, isSourceTransformableInTree, visibleSelectedSourceRoots } from '../source/source-selection';
import { ProgramControls, type ProgramControlsProps } from './program-controls';
import { SelectionFrames } from './selection-frames';
import { useWorkbenchContext } from './workbench-context';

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

export interface MonitorStageProps {
  previewCanvasRef: RefObject<HTMLCanvasElement | null>;
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  runtimeProgramProject: RuntimeProject;
  runtimeOutgoingProject: RuntimeProject | null;
  runtimeSources: RuntimeSource[];
  previewMediaSourceIds: ReadonlySet<string>;
  mediaElements: Map<string, HTMLMediaElement>;
  slides: ProgramControlsProps['slides'];
  modifierLabel: string;
}

/**
 * Preview and Program canvases with selection frames, snap guides, browser
 * interaction and the transition/media/slide controls under them.
 */
export function MonitorStage({
  previewCanvasRef, programCanvasRef, runtimeProgramProject, runtimeOutgoingProject, runtimeSources, previewMediaSourceIds,
  mediaElements, slides, modifierLabel,
}: MonitorStageProps) {
  const { api, workbench, features, runtime, actions } = useWorkbenchContext();
  const { sources, scenes, program, multiview, workspace, capture } = features;
  const { project, activeScene, liveScene, runtimeDraftProject, programSourceIds, resourceStatuses, videoElements, imageElements,
    previewVideoElements } = runtime;
  const { setActionError } = actions;

  const monitorStageRef = useRef<HTMLDivElement>(null);
  const browserInteractionButtonRef = useRef<HTMLButtonElement>(null);
  const [previewSize, setPreviewSize] = useState({ width: 0, height: 0 });
  const [previewDevicePixelRatio, setPreviewDevicePixelRatio] = useState(1);
  const [browserInteract, setBrowserInteract] = useState(false);

  useEffect(() => {
    const monitorStage = monitorStageRef.current;
    if (!monitorStage) return;
    const updatePreviewSize = () => {
      const available = monitorPreviewAvailableSize(monitorStage, project.studioMode);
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
  }, [project.studioMode, project.output.width, project.output.height]);

  // Interaction is scoped to one selected browser source in one workspace.
  useEffect(() => { setBrowserInteract(false); }, [sources.selectedSourceId, project.activeSceneId, workspace.activeCollectionId, workspace.activeProfileId]);

  const selectedSourceFrames = visibleSelectedSourceRoots(activeScene.sources, sources.selectedSourceIds).map((source) => ({
    source,
    rect: outputRectFromCanvasRect(
      source.transform,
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

  const runtimePreviewScene = runtimeDraftProject.scenes.find((scene) => scene.id === activeScene.id)!;
  const runtimeProgramScene = runtimeProgramProject.scenes.find((scene) => scene.id === liveScene.id)!;
  const runtimeOutgoingScene = runtimeOutgoingProject?.scenes.find((scene) => scene.id === program.outgoingScene?.id);
  const programPreviewSize = fitPreviewSize(previewSize.width, previewSize.height, runtimeProgramProject.output.width, runtimeProgramProject.output.height);
  const previewCompositionScale = multiview.previewCaptureActive ? 1 : previewRenderScale(
    previewSize,
    { width: runtimeDraftProject.output.width, height: runtimeDraftProject.output.height },
    previewDevicePixelRatio,
  );
  const activeSceneVisibleSourceIds = getVisibleSourceIdsForScenes(project.scenes, [activeScene.id]);
  const selectedSource = sources.selectedSource;
  const browserInteractionSourceId = selectedSource?.kind === 'browser' && activeSceneVisibleSourceIds.has(selectedSource.id)
    ? getSourceRuntimeId(selectedSource, { width: project.output.baseWidth, height: project.output.baseHeight }) : null;
  const browserInteractionControl = browserInteractionSourceId && <Button.Icon ref={browserInteractionButtonRef} variant="ghost" size="xs"
    label="Interact with browser" tooltip="Interact with browser · Esc to exit" pressed={browserInteract} onClick={() => setBrowserInteract((value) => !value)}><MousePointer2 /></Button.Icon>;
  const exitBrowserInteraction = () => {
    setBrowserInteract(false);
    browserInteractionButtonRef.current?.focus();
  };
  const interactionOverlay = (scene: typeof runtimePreviewScene) => browserInteract && <BrowserInteractionOverlay scene={scene} output={project.output} selectedSourceId={browserInteractionSourceId}
    imageElements={imageElements} sendBrowserSourceInput={api.sendBrowserSourceInput} onExit={exitBrowserInteraction}
    onError={(error) => setActionError(`Browser interaction failed: ${friendlyError(error)}`)} />;
  const selection = <SelectionFrames frames={selectedSourceFrames} output={project.output} canResize={canResizeSelectedSource} primarySourceId={sources.selectedSourceId} modifierLabel={modifierLabel} />;

  return (
    <section className="monitor-dock">
      <div ref={monitorStageRef} className={`monitor-stage ${project.studioMode ? 'studio' : ''}`}>
        {project.studioMode && <div key="preview-panel" className="stage-panel">
          <div className="stage-label"><span><StatusDot tone="brand" label="Preview" />PREVIEW</span><b>{activeScene.name}</b>{browserInteractionControl}<Button.Icon variant="ghost" size="xs" label="Open preview projector" tooltip="Open preview projector" onClick={() => multiview.openProjector('preview')}><ExternalLink /></Button.Icon></div>
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- role=application canvas: pointer direct manipulation plus the global Arrow / Alt+Arrow nudge and resize keys */}
          <div className="stage-surface" role="application" tabIndex={0} aria-label={STAGE_LABEL('Preview', activeScene.name)} style={previewSize} onPointerDown={(event) => sources.handleStagePointerDown(event, activeScene)} onPointerMove={sources.handleStagePointerMove} onPointerUp={sources.handleStagePointerUp} onPointerCancel={sources.handleStagePointerUp}>
            <CanvasComposition ref={previewCanvasRef} project={runtimeDraftProject} scene={runtimePreviewScene} videoElements={videoElements} overlayVideoElements={previewVideoElements} imageElements={imageElements} renderScale={previewCompositionScale} />
            {stageSnapGuides}
            {interactionOverlay(runtimePreviewScene)}
            {selection}
          </div>
        </div>}
        <div key="program-panel" className="stage-panel program-panel">
          <div className="stage-label"><span><StatusDot tone="error" label="Program" />PROGRAM</span><b>{liveScene.name}</b>{!project.studioMode && browserInteractionControl}</div>
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- role=application canvas: pointer direct manipulation plus the global Arrow / Alt+Arrow nudge and resize keys */}
          <div className="stage-surface" role="application" tabIndex={0} aria-label={STAGE_LABEL('Program', liveScene.name)} style={programPreviewSize} onPointerDown={!project.studioMode ? (event) => sources.handleStagePointerDown(event, liveScene) : undefined} onPointerMove={!project.studioMode ? sources.handleStagePointerMove : undefined} onPointerUp={!project.studioMode ? sources.handleStagePointerUp : undefined} onPointerCancel={!project.studioMode ? sources.handleStagePointerUp : undefined}>
            <CanvasComposition ref={programCanvasRef} project={runtimeProgramProject} scene={runtimeProgramScene} outgoingProject={runtimeOutgoingProject ?? undefined} outgoingScene={runtimeOutgoingScene} videoElements={videoElements} imageElements={imageElements} transition={scenes.transition} onTransitionEnd={scenes.finishTransition} />
            {!project.studioMode && stageSnapGuides}
            {!project.studioMode && interactionOverlay(runtimeProgramScene)}
            {!project.studioMode && selection}
          </div>
        </div>
      </div>
      <ProgramControls
        studioMode={project.studioMode}
        transition={{
          type: scenes.transitionType, setType: scenes.setTransitionType, color: scenes.transitionColor, setColor: scenes.setTransitionColor,
          ms: scenes.transitionMs, setMs: scenes.setTransitionMs, canTransition: program.canTransition(project.activeSceneId),
          onTransition: () => scenes.transitionScene(),
        }}
        media={{ sources: runtimeSources, programSourceIds, previewSourceIds: previewMediaSourceIds, elements: mediaElements,
          playbackStates: capture.mediaPlaybackStates, resourceStatuses, onError: setActionError }}
        slides={slides}
      />
      {/* Last in DOM order (visually it sits on the panel's bottom edge). A focusable separator is a widget per the WAI-ARIA window splitter pattern. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        className="workbench-panel-resizer"
        role="separator"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- focusable window splitter
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label="Resize bottom panel"
        aria-valuemin={BOTTOM_PANEL_MIN_HEIGHT}
        aria-valuenow={workbench.bottomPanelHeight ?? undefined}
        title="Drag or use Up and Down arrows to resize · double-click or Enter to reset"
        onPointerDown={workbench.startPanelResize}
        onPointerMove={workbench.moveWorkbenchResize}
        onPointerUp={workbench.endWorkbenchResize}
        onPointerCancel={workbench.endWorkbenchResize}
        onKeyDown={workbench.handlePanelResizeKeyDown}
        onDoubleClick={() => workbench.resetWorkbenchDimension('bottomPanelHeight')}
      />
    </section>
  );
}
