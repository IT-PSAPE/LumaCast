import { useEffect, useRef, useState, type RefObject } from 'react';
import { ReacstButton, StatusDot } from '@lumacast/ui';
import { ExternalLink, MousePointer2 } from 'lucide-react';
import { BrowserInteractionOverlay } from '../browser-interaction';
import { CanvasComposition } from '../canvas-composition';
import { friendlyError } from '../shared/friendly-error';
import { fitPreviewSize } from '../preview-layout';
import { outputRectFromCanvasRect } from '../output-scaling';
import { getSourceRuntimeId, type RuntimeProject, type RuntimeSource } from '../source-runtime';
import { getVisibleSourceIdsForScenes } from '../../shared/scene-reference-graph';
import { canResizeSourceTree, isSourceTransformableInTree, visibleSelectedSourceRoots } from '../source-selection';
import { ProgramControls, type ProgramControlsProps } from './program-controls';
import { SelectionFrames } from './selection-frames';
import { useWorkbenchContext } from './workbench-context';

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
  const { project, activeScene, liveScene, runtimeDraftProject, programSourceIds, resourceStatuses, videoElements, imageElements } = runtime;
  const { setActionError } = actions;

  const monitorStageRef = useRef<HTMLDivElement>(null);
  const browserInteractionButtonRef = useRef<HTMLButtonElement>(null);
  const [previewSize, setPreviewSize] = useState({ width: 0, height: 0 });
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
    updatePreviewSize();
    return () => observer.disconnect();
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
  const activeSceneVisibleSourceIds = getVisibleSourceIdsForScenes(project.scenes, [activeScene.id]);
  const selectedSource = sources.selectedSource;
  const browserInteractionSourceId = selectedSource?.kind === 'browser' && activeSceneVisibleSourceIds.has(selectedSource.id)
    ? getSourceRuntimeId(selectedSource, { width: project.output.baseWidth, height: project.output.baseHeight }) : null;
  const browserInteractionControl = browserInteractionSourceId && <ReacstButton.Icon ref={browserInteractionButtonRef} variant="ghost" size="xs"
    label="Interact with browser" tooltip="Interact with browser · Esc to exit" pressed={browserInteract} onClick={() => setBrowserInteract((value) => !value)}><MousePointer2 /></ReacstButton.Icon>;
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
      <div
        className="workbench-panel-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize bottom panel"
        title="Drag to resize · double-click to reset"
        onPointerDown={workbench.startPanelResize}
        onPointerMove={workbench.moveWorkbenchResize}
        onPointerUp={workbench.endWorkbenchResize}
        onPointerCancel={workbench.endWorkbenchResize}
        onDoubleClick={() => workbench.resetWorkbenchDimension('bottomPanelHeight')}
      />
      <div ref={monitorStageRef} className={`monitor-stage ${project.studioMode ? 'studio' : ''}`}>
        {project.studioMode && <div key="preview-panel" className="stage-panel">
          <div className="stage-label"><span>PREVIEW</span><b>{activeScene.name}</b>{browserInteractionControl}<ReacstButton.Icon variant="ghost" size="xs" label="Open preview projector" tooltip="Open preview projector" onClick={() => multiview.openProjector('preview')}><ExternalLink /></ReacstButton.Icon></div>
          <div className="stage-surface" style={previewSize} onPointerDown={(event) => sources.handleStagePointerDown(event, activeScene)} onPointerMove={sources.handleStagePointerMove} onPointerUp={sources.handleStagePointerUp} onPointerCancel={sources.handleStagePointerUp}>
            <CanvasComposition ref={previewCanvasRef} project={runtimeDraftProject} scene={runtimePreviewScene} videoElements={videoElements} imageElements={imageElements} />
            {stageSnapGuides}
            {interactionOverlay(runtimePreviewScene)}
            {selection}
          </div>
        </div>}
        <div key="program-panel" className="stage-panel program-panel">
          <div className="stage-label"><span><StatusDot tone="error" />PROGRAM</span><b>{liveScene.name}</b>{!project.studioMode && browserInteractionControl}</div>
          <div className="stage-surface" style={programPreviewSize} onPointerDown={!project.studioMode ? (event) => sources.handleStagePointerDown(event, liveScene) : undefined} onPointerMove={!project.studioMode ? sources.handleStagePointerMove : undefined} onPointerUp={!project.studioMode ? sources.handleStagePointerUp : undefined} onPointerCancel={!project.studioMode ? sources.handleStagePointerUp : undefined}>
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
    </section>
  );
}
