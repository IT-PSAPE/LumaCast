import type { ReactNode } from 'react';
import { BindingProvider } from '@lumacast/canvas';
import { useStageScene, useStageBindingValue } from './use-stage-scene';
import { useNdi } from '../../contexts/app-context';
import { SurfaceFrame } from './surface-frame';
import { SceneRenderStage } from '../../rendering/scene-render-stage';

export function StageSurface({ label }: { label?: ReactNode }) {
  const stageScene = useStageScene();
  const bindingValue = useStageBindingValue(stageScene);

  // Mirrors the configured alpha for the stage NDI sender so the operator
  // sees exactly what the stage feed would look like over a transparent base.
  const { state: { outputConfigs } } = useNdi();
  const checkerboard = outputConfigs.stage.withAlpha;

  return (
    <BindingProvider value={bindingValue}>
      <SurfaceFrame label={label} checkerboard={checkerboard}>
        <SceneRenderStage
          scene={stageScene}
          surface="stage"
          className="h-full w-full"
        />
      </SurfaceFrame>
    </BindingProvider>
  );
}
