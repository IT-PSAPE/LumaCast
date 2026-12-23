import type { ReactNode } from 'react';
import { BindingProvider } from '@lumacast/canvas';
import { useProgramOutput } from './use-program-output';
import { useProgramBindingValue } from './use-stage-scene';
import { SurfaceFrame } from './surface-frame';
import { SceneRenderStage } from '../../rendering/scene-render-stage';

export function ProgramSurface({ label }: { label?: ReactNode }) {
  const { scene, background } = useProgramOutput();
  const bindingValue = useProgramBindingValue(scene);
  const checkerboard = background === 'transparent';

  return (
    <BindingProvider value={bindingValue}>
      <SurfaceFrame label={label} checkerboard={checkerboard}>
        <SceneRenderStage
          scene={scene}
          surface="show"
          className="h-full w-full"
        />
      </SurfaceFrame>
    </BindingProvider>
  );
}
