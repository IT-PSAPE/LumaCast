import { useStageViewportController } from '@lumacast/canvas';
import { SceneFrame } from '../../components/display/scene-frame';
import { useElements, useRenderScenes } from '../../contexts/canvas/canvas-context';
import { useActiveEditorSource } from '../../contexts/canvas/use-active-editor-source';
import { SceneRenderStage } from '../../rendering/scene-render-stage';
import { SceneStage } from './scene-stage';

export function StageViewport() {
  const activeEditorSource = useActiveEditorSource();
  const { editScene, showScene } = useRenderScenes();
  const { createFromMedia } = useElements();
  const { actions, state } = useStageViewportController({
    activeEditorSource, editScene, showScene, createFromMedia,
  });
  const StageComponent = state.editable ? SceneStage : SceneRenderStage;

  return (
    <div className="grid h-full min-h-0 place-items-center overflow-hidden bg-primary">
      <SceneFrame width={state.scene.width} height={state.scene.height} fit="contain" className="border border-primary shadow-2xl" stageClassName="z-10" checkerboard>
        <StageComponent
          scene={state.scene}
          surface="deck-editor"
          className="h-full w-full"
          onDragOver={actions.handleDragOver}
          onDrop={actions.handleDrop}
          onViewportChange={actions.handleViewportChange}
        />
      </SceneFrame>
    </div>
  );
}
