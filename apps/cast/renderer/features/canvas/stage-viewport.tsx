import { useStageViewportController } from '@lumacast/canvas';
import { SceneFrame } from '../../components/display/scene-frame';
import { useElements, useRenderScenes } from '../../contexts/canvas/canvas-context';
import { useActiveEditorSource } from '../../contexts/canvas/use-active-editor-source';
import { SceneRenderStage } from '../../rendering/scene-render-stage';
import { SceneStage } from './scene-stage';
import type { RefObject } from 'react';

export function StageViewport({ beginTextEditRef }: { beginTextEditRef?: RefObject<((id: string) => void) | null> } = {}) {
  const activeEditorSource = useActiveEditorSource();
  const { editScene, showScene } = useRenderScenes();
  const { createFromMedia } = useElements();
  const { actions, state } = useStageViewportController({
    activeEditorSource, editScene, showScene, createFromMedia,
  });
  const stageProps = {
    scene: state.scene,
    surface: 'deck-editor' as const,
    className: 'h-full w-full',
    onDragOver: actions.handleDragOver,
    onDrop: actions.handleDrop,
    onViewportChange: actions.handleViewportChange,
  };

  return (
    <div className="grid h-full min-h-0 place-items-center overflow-hidden bg-primary">
      <SceneFrame width={state.scene.width} height={state.scene.height} fit="contain" className="border border-primary shadow-2xl" stageClassName="z-10" checkerboard>
        {state.editable ? <SceneStage {...stageProps} beginTextEditRef={beginTextEditRef} /> : <SceneRenderStage {...stageProps} />}
      </SceneFrame>
    </div>
  );
}
