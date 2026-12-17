import { forwardRef } from 'react';
import { CanvasComposition } from '../canvas/canvas-composition';
import { useWorkbenchContext } from './workbench-context';

/**
 * Preview at full output size, off the visible page, for an app that sends it somewhere. The Preview monitor's own
 * canvas is drawn at the monitor's size and goes away with it.
 */
export const PreviewOutputCanvas = forwardRef<HTMLCanvasElement>(function PreviewOutputCanvas(_props, ref) {
  const { activeScene, runtimeDraftProject, videoElements, previewVideoElements, imageElements } = useWorkbenchContext().runtime;
  return (
    <div className="program-offscreen" aria-hidden="true">
      <CanvasComposition ref={ref} project={runtimeDraftProject} scene={runtimeDraftProject.scenes.find((scene) => scene.id === activeScene.id)!}
        videoElements={videoElements} overlayVideoElements={previewVideoElements} imageElements={imageElements} />
    </div>
  );
});
